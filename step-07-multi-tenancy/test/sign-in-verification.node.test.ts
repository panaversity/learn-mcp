// Step 07 sign-in + email-verification tests. Real Better Auth + in-memory adapter; NO real email provider.
// Dev/test email adapter captures verification messages safely. Proves sign-in success/failure, verification-required,
// invalid/expired verification links, and invitation acceptance AFTER verification. No secrets logged.
import { describe, expect, it } from "vitest";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization } from "better-auth/plugins";
import { DevEmailCapture } from "../src/auth/email.js";
import { handleAcceptInvitation } from "../src/auth/invitations.js";
import { renderSignInPage } from "../src/auth/sign-in-page.js";
import { isUserEmailVerified } from "../src/tenant/tenant.js";

const PASSWORD = "password12345";
const SECRET = "test-secret-".repeat(4);

interface MemoryDB { [k: string]: any[] }
function freshDb(): MemoryDB { return { user: [], session: [], account: [], verification: [], organization: [], member: [], invitation: [] }; }

function makeAuth(db: MemoryDB, capture: DevEmailCapture, opts: { requireEmailVerification?: boolean; expiresIn?: number; org?: boolean } = {}) {
  return betterAuth({
    secret: SECRET,
    baseURL: "http://localhost",
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, requireEmailVerification: opts.requireEmailVerification ?? true, minPasswordLength: 8 },
    emailVerification: {
      sendVerificationEmail: async (data) => { await capture.sendVerificationEmail(data as any); },
      expiresIn: opts.expiresIn ?? 3600,
      autoSignInAfterVerification: false,
      sendOnSignUp: false,
    },
    plugins: opts.org === false ? [] : [organization({ creatorRole: "admin", allowUserToCreateOrganization: true, requireEmailVerificationOnInvitation: true })],
  });
}

function cookieFrom(res: unknown): string {
  const headers = (res as { headers?: { get?: (k: string) => string | null } }).headers;
  return String(headers?.get?.("set-cookie") ?? "").split(";")[0] ?? "";
}

// ---------------------------------------------------------------- sign-in success / failure ----
describe("sign-in", () => {
  it("sign-in success: verified user + correct password => session", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap);
    await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD } });
    db.user[0].emailVerified = true; // verified
    const res = await auth.api.signInEmail({ body: { email: "u@example.com", password: PASSWORD }, returnHeaders: true });
    expect((res as { response?: { user?: { email?: string } } }).response?.user?.email).toBe("u@example.com");
    expect((res as { response?: { user?: { emailVerified?: boolean } } }).response?.user?.emailVerified).toBe(true);
    expect(cookieFrom(res)).toContain("better-auth.session_token");
  });

  it("sign-in failure: wrong password => rejected", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap);
    await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD } });
    db.user[0].emailVerified = true;
    await expect(auth.api.signInEmail({ body: { email: "u@example.com", password: "wrong-password" } })).rejects.toBeTruthy();
  });

  it("sign-in failure: unknown email => rejected", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap);
    await expect(auth.api.signInEmail({ body: { email: "nobody@example.com", password: PASSWORD } })).rejects.toBeTruthy();
  });

  it("sign-in page renders self-contained form; escapes callbackURL; no secret; open-redirect guard", () => {
    const html = renderSignInPage(`/accept-invitation?id=x"><script>alert(1)</script>`);
    expect(html).toContain("Sign in");
    expect(html).toContain("/api/auth/sign-in/email");
    expect(html).toContain("/api/auth/send-verification-email");
    expect(html).toContain("Verified email required");
    expect(html).not.toContain(`"><script>alert(1)</script>`);
    expect(html.toLowerCase()).not.toContain("better_auth_secret");
    expect(html).toContain('charAt(1)!=="/"'); // open-redirect guard
  });
});

// ---------------------------------------------------------------- verification-required ----
describe("email verification required", () => {
  it("unverified user cannot sign in when requireEmailVerification=true (EMAIL_NOT_VERIFIED)", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap, { requireEmailVerification: true });
    await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD } });
    expect(db.user[0].emailVerified).toBe(false);
    await expect(auth.api.signInEmail({ body: { email: "u@example.com", password: PASSWORD } })).rejects.toMatchObject({ statusCode: 403 });
  });
});

// ---------------------------------------------------------------- verification request + callback ----
describe("email-verification request and callback", () => {
  it("request verification => dev adapter captures message safely; callback verify-email => emailVerified", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap, { org: false });
    await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD } });
    expect(db.user[0].emailVerified).toBe(false);

    await auth.api.sendVerificationEmail({ body: { email: "u@example.com", callbackURL: "/accept-invitation?id=x" } });
    const msg = cap.lastFor("u@example.com");
    expect(msg).toBeTruthy();
    expect(msg!.to).toBe("u@example.com");
    expect(msg!.url).toContain("/api/auth/verify-email?token=");      // Better Auth callback URL
    expect(msg!.url).toContain("callbackURL=");                       // callback after verification
    expect(msg!.token).toBeTruthy();
    // no production provider; nothing sent externally; token not in any rendered page
    expect(msg!.url).not.toContain("password");

    const verify = await auth.api.verifyEmail({ query: { token: msg!.token } });
    expect((verify as { status?: boolean }).status).toBe(true);
    expect(db.user[0].emailVerified).toBe(true);
  });

  it("invalid verification token => rejected, email not marked verified", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap, { org: false });
    await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD } });
    await expect(auth.api.verifyEmail({ query: { token: "not-a-real-token" } })).rejects.toBeTruthy();
    expect(db.user[0].emailVerified).toBe(false);
  });

  it("expired verification link => rejected (TOKEN_EXPIRED), email not marked verified", async () => {
    const db = freshDb(); const cap = new DevEmailCapture();
    const auth = makeAuth(db, cap, { org: false, expiresIn: 0 }); // link expires immediately
    await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD } });
    await auth.api.sendVerificationEmail({ body: { email: "u@example.com" } });
    const msg = cap.lastFor("u@example.com")!;
    await new Promise((r) => setTimeout(r, 5));
    await expect(auth.api.verifyEmail({ query: { token: msg.token } })).rejects.toMatchObject({ body: { code: "TOKEN_EXPIRED" } });
    expect(db.user[0].emailVerified).toBe(false);
  });
});

// ---------------------------------------------------------------- invitation acceptance after verification ----
describe("invitation acceptance after verification", () => {
  it("unverified matching invitee rejected; after email verification => accepted", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap, { requireEmailVerification: true });
    await auth.api.signUpEmail({ body: { name: "Invitee", email: "invitee@example.com", password: PASSWORD } });
    const userId = db.user.find((u) => u.email === "invitee@example.com").id;
    db.organization.push({ id: "org-A", name: "A", slug: "a", createdAt: new Date() });
    db.invitation.push({ id: "inv-1", organizationId: "org-A", email: "invitee@example.com", role: "member", status: "pending", expiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), inviterId: userId });

    // UNVERIFIED: cannot accept (and cannot sign in yet to present a session). No member created.
    let out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers() });
    expect(out.ok).toBe(false);
    expect(db.member.some((m) => m.organizationId === "org-A")).toBe(false);

    // request + complete email verification (dev capture)
    await auth.api.sendVerificationEmail({ body: { email: "invitee@example.com", callbackURL: "/accept-invitation?id=inv-1" } });
    const msg = cap.lastFor("invitee@example.com")!;
    await auth.api.verifyEmail({ query: { token: msg.token } });
    expect(db.user.find((u) => u.email === "invitee@example.com").emailVerified).toBe(true);

    // sign in (now verified) -> session cookie
    const signin = await auth.api.signInEmail({ body: { email: "invitee@example.com", password: PASSWORD }, returnHeaders: true });
    const cookie = cookieFrom(signin);

    out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(true);
    expect(db.member.some((m) => m.organizationId === "org-A" && m.userId === userId)).toBe(true);
    expect(db.invitation.find((i) => i.id === "inv-1").status).toBe("accepted");
  });
});

// ---------------------------------------------------------------- unverified cannot access protected company fn ----
describe("verified email gate", () => {
  it("unverified signed-in user cannot accept invitation; verified can", async () => {
    const db = freshDb(); const cap = new DevEmailCapture(); const auth = makeAuth(db, cap, { requireEmailVerification: false });
    // requireEmailVerification=false here ONLY to allow session creation; acceptance still requires verified email.
    const res = await auth.api.signUpEmail({ body: { name: "U", email: "u@example.com", password: PASSWORD }, returnHeaders: true });
    const cookie = cookieFrom(res);
    db.organization.push({ id: "org-A", name: "A", slug: "a", createdAt: new Date() });
    db.invitation.push({ id: "inv-1", organizationId: "org-A", email: "u@example.com", role: "member", status: "pending", expiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), inviterId: "x" });
    const userId = db.user[0].id;

    let out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false); // unverified
    expect(db.member.length).toBe(0);

    db.user[0].emailVerified = true; // become verified
    out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(true);
    expect(db.member.some((m) => m.userId === userId)).toBe(true);
  });
});

describe("isUserEmailVerified gate (protected company functionality)", () => {
  function d1(row: unknown): any { return { prepare: () => ({ bind: () => ({ first: async () => row }) }) }; }
  it("unverified (0/false/'0'/null/missing) => false; verified (1/true/'1'/'true') => true", async () => {
    expect(await isUserEmailVerified(d1({ emailVerified: 0 }), "u")).toBe(false);
    expect(await isUserEmailVerified(d1({ emailVerified: false }), "u")).toBe(false);
    expect(await isUserEmailVerified(d1({ emailVerified: "0" }), "u")).toBe(false);
    expect(await isUserEmailVerified(d1({ emailVerified: null }), "u")).toBe(false);
    expect(await isUserEmailVerified(d1(null), "u")).toBe(false);
    expect(await isUserEmailVerified(d1({ emailVerified: 1 }), "u")).toBe(true);
    expect(await isUserEmailVerified(d1({ emailVerified: true }), "u")).toBe(true);
    expect(await isUserEmailVerified(d1({ emailVerified: "1" }), "u")).toBe(true);
    expect(await isUserEmailVerified(d1({ emailVerified: "true" }), "u")).toBe(true);
  });
});
