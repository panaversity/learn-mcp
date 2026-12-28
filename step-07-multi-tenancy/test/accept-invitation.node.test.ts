// Step 07 browser invitation-acceptance tests. Real Better Auth + in-memory adapter (no D1, no network, no email).
// Proves: valid invitation accepted; invalid/expired rejected; wrong-company (wrong recipient) rejected;
// unauthenticated rejected; unverified email rejected; caller cannot inject a company/user; no secret is rendered.
import { describe, expect, it } from "vitest";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization } from "better-auth/plugins";
import { handleAcceptInvitation } from "../src/auth/invitations.js";
import { renderAcceptInvitationPage } from "../src/auth/invitation-page.js";

const PASSWORD = "password12345";
const SECRET = "test-secret-".repeat(4);

interface MemoryDB { [k: string]: any[] }

function makeAuth(db: MemoryDB) {
  return betterAuth({
    secret: SECRET,
    baseURL: "http://localhost",
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, requireEmailVerification: false, minPasswordLength: 8 },
    plugins: [organization({ creatorRole: "admin", allowUserToCreateOrganization: true, requireEmailVerificationOnInvitation: true })],
  });
}

async function freshDb() {
  const db: MemoryDB = { user: [], session: [], account: [], verification: [], organization: [], member: [], invitation: [] };
  return db;
}

async function signUp(auth: ReturnType<typeof makeAuth>, email: string) {
  const res = await auth.api.signUpEmail({ body: { name: "Invitee", email, password: PASSWORD }, returnHeaders: true });
  const headers = (res as { headers?: { get?: (k: string) => string | null } }).headers;
  const setCookie = headers?.get?.("set-cookie") ?? "";
  const cookie = String(setCookie).split(";")[0] ?? "";
  return { cookie };
}

function seedOrg(db: MemoryDB, orgId = "org-A", name = "Company A") {
  db.organization.push({ id: orgId, name, slug: orgId.toLowerCase(), createdAt: new Date() });
}

function seedInvitation(
  db: MemoryDB,
  over: Partial<{ id: string; organizationId: string; email: string; role: string; status: string; expiresAt: Date; inviterId: string }> = {},
) {
  const inv = {
    id: over.id ?? "inv-1",
    organizationId: over.organizationId ?? "org-A",
    email: over.email ?? "invitee@example.com",
    role: over.role ?? "member",
    status: over.status ?? "pending",
    expiresAt: over.expiresAt ?? new Date(Date.now() + 86_400_000),
    createdAt: new Date(),
    inviterId: over.inviterId ?? "inviter-1",
  };
  db.invitation.push(inv);
  return inv;
}

// ---------------------------------------------------------------- valid invitation ----
describe("accept-invitation: valid invitation", () => {
  it("signed-in, verified, matching email + pending non-expired invitation => accepted, member created for session user", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user.find((u) => u.email === "invitee@example.com").emailVerified = true; // verified email required
    seedOrg(db);
    const userId = db.user.find((u) => u.email === "invitee@example.com").id;
    seedInvitation(db, { id: "inv-1", email: "invitee@example.com", organizationId: "org-A" });

    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.organizationId).toBe("org-A");
      expect(out.memberId).toBeTruthy();
    }
    // invitation marked accepted; member row created for the SESSION user in the invitation's company
    expect(db.invitation.find((i) => i.id === "inv-1").status).toBe("accepted");
    expect(db.member.some((m) => m.organizationId === "org-A" && m.userId === userId)).toBe(true);
  });

  it("email match is case-insensitive", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "Invitee@Example.com");
    db.user[0].emailVerified = true;
    seedOrg(db);
    seedInvitation(db, { email: "invitee@example.com" });
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(true);
  });
});

// ---------------------------------------------------------------- invalid / expired invitation ----
describe("accept-invitation: invalid / expired invitation", () => {
  it("nonexistent invitation id => rejected (INVITATION_NOT_FOUND, 400), no member created", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user[0].emailVerified = true;
    seedOrg(db);
    const out = await handleAcceptInvitation(auth, { invitationId: "nope", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(400); expect(out.code).toBe("INVITATION_NOT_FOUND"); }
    expect(db.member.length).toBe(0);
  });

  it("expired invitation => rejected, no member created", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user[0].emailVerified = true;
    seedOrg(db);
    seedInvitation(db, { expiresAt: new Date(Date.now() - 1000) }); // in the past
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false);
    expect(db.member.length).toBe(0);
    expect(db.invitation[0].status).toBe("pending"); // not silently accepted
  });

  it("non-pending invitation (already accepted / canceled) => rejected", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user[0].emailVerified = true;
    seedOrg(db);
    seedInvitation(db, { status: "accepted" });
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false);
  });

  it("missing invitation id => rejected (400 INVITATION_ID_REQUIRED)", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user[0].emailVerified = true;
    const out = await handleAcceptInvitation(auth, { invitationId: "   ", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(400); expect(out.code).toBe("INVITATION_ID_REQUIRED"); }
  });
});

// ---------------------------------------------------------------- wrong-company invitation ----
describe("accept-invitation: wrong-company invitation", () => {
  it("invitation addressed to a different email => rejected (FORBIDDEN), no member created in that company", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user[0].emailVerified = true;
    seedOrg(db, "org-A", "Company A");
    seedOrg(db, "org-B", "Company B");
    // invitation belongs to company B but is addressed to someone else
    seedInvitation(db, { id: "inv-other", organizationId: "org-B", email: "someone-else@example.com" });
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-other", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(403); expect(out.code).toBe("YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION"); }
    expect(db.member.some((m) => m.organizationId === "org-B")).toBe(false);
  });

  it("caller cannot inject a company/user: only invitationId is read; target company comes from the stored invitation", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com");
    db.user[0].emailVerified = true;
    seedOrg(db, "org-A");
    seedOrg(db, "org-evil");
    seedInvitation(db, { id: "inv-1", organizationId: "org-A", email: "invitee@example.com" });
    // wrapper signature only accepts invitationId; extra fields are not part of the API
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(true);
    expect(db.member.some((m) => m.organizationId === "org-evil")).toBe(false);
    expect(db.member.some((m) => m.organizationId === "org-A")).toBe(true);
  });
});

// ---------------------------------------------------------------- unauthenticated access ----
describe("accept-invitation: unauthenticated access", () => {
  it("no session cookie => rejected (401 UNAUTHORIZED), no member created, invitation stays pending", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    seedOrg(db);
    seedInvitation(db, { email: "invitee@example.com" });
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers() });
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(401); expect(out.code).toBe("UNAUTHORIZED"); }
    expect(db.member.length).toBe(0);
    expect(db.invitation[0].status).toBe("pending");
  });

  it("connector OAuth bearer token is NOT a browser session => rejected", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    seedOrg(db);
    seedInvitation(db, { email: "invitee@example.com" });
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ authorization: "Bearer connector-oauth-token" }) });
    expect(out.ok).toBe(false);
    expect(db.member.length).toBe(0);
  });
});

// ---------------------------------------------------------------- verified email requirement ----
describe("accept-invitation: verified email requirement", () => {
  it("signed-in but UNVERIFIED email matching the invitation => rejected (FORBIDDEN EMAIL_VERIFICATION_REQUIRED...)", async () => {
    const db = await freshDb();
    const auth = makeAuth(db);
    const { cookie } = await signUp(auth, "invitee@example.com"); // emailVerified defaults false; not flipped
    seedOrg(db);
    seedInvitation(db, { email: "invitee@example.com" });
    const out = await handleAcceptInvitation(auth, { invitationId: "inv-1", headers: new Headers({ cookie }) });
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(403); expect(out.code).toBe("EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION"); }
    expect(db.member.length).toBe(0);
  });
});

// ---------------------------------------------------------------- page rendering ----
describe("accept-invitation page", () => {
  it("renders a self-contained signed-in page; escapes injected id; renders no secret/token/connection string", () => {
    const html = renderAcceptInvitationPage(`"><script>alert(1)</script>`);
    expect(html).toContain("Accept your invitation");
    expect(html).toContain("signed in");
    expect(html).not.toContain(`"><script>alert(1)</script>`); // injected id is escaped
    expect(html.toLowerCase()).not.toContain("better_auth_secret");
    expect(html.toLowerCase()).not.toContain("postgres://");
    expect(html.toLowerCase()).not.toContain("session_token");
  });

  it("handles a missing invitation id without throwing", () => {
    const html = renderAcceptInvitationPage(null);
    expect(html).toContain("Accept your invitation");
  });
});
