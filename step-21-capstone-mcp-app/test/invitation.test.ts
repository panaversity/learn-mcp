import { exports, env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";

const OWNER_ID = "invite-owner-1";
const ORG_ID = "invite-org-1";
const BASE = "http://localhost:5173";

function cookiesFrom(response: Response): string {
  const list = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
  return list.map((line) => line.split(";")[0]?.trim() ?? "").filter(Boolean).join("; ");
}

async function signUp(name: string, email: string): Promise<{ cookie: string; userId: string }> {
  const response = await exports.default.fetch(new Request(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { host: "localhost:5173", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ name, email, password: "TestPassword-123456!" })
  }));
  expect(response.status).toBe(200);
  const data = await response.json() as { user: { id: string } };
  const cookie = cookiesFrom(response);
  expect(cookie.length).toBeGreaterThan(0);
  return { cookie, userId: data.user.id };
}

async function insertInvitation(id: string, email: string, role = "staff", expiresOffsetMs = 3_600_000): Promise<void> {
  const now = Date.now();
  await env.AUTH_DB.prepare(
    "INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?,?,?,?,?,?,?,?)"
  ).bind(id, ORG_ID, email, role, "pending", now + expiresOffsetMs, now, OWNER_ID).run();
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(OWNER_ID, "Owner", "owner@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(ORG_ID, "Invited Example Distributors", "invited-example-distributors", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("member-owner-1", ORG_ID, OWNER_ID, "owner", now).run();
});

describe("invitation acceptance", () => {
  it("offers both sign-in and account creation when signed out, without looping", async () => {
    const id = "inv-signed-out-1";
    await insertInvitation(id, "signed-out@example.test");
    const response = await exports.default.fetch(new Request(`${BASE}/accept-invitation?invitationId=${id}`, {
      headers: { host: "localhost:5173" }
    }));
    expect(response.status).toBe(401);
    const html = await response.text();
    expect(html).toContain(">Sign in</a>");
    expect(html).toContain(">Create an account</a>");
    expect(html).toContain("mode=signup");
    expect(html).toContain("redirect=%2Faccept-invitation%3FinvitationId%3D");
  }, 20_000);

  it("lets a freshly signed-up (unverified email) user accept and activates the invited company", async () => {
    const email = "new-invitee@example.test";
    const { cookie, userId } = await signUp("New Invitee", email);

    const dbUser = await env.AUTH_DB.prepare("SELECT emailVerified FROM user WHERE id = ?").bind(userId).first<{ emailVerified: number }>();
    expect(Number(dbUser?.emailVerified ?? 0)).toBe(0);

    const id = "inv-fresh-user-1";
    await insertInvitation(id, email, "manager");

    const getResponse = await exports.default.fetch(new Request(`${BASE}/accept-invitation?invitationId=${id}`, {
      headers: { host: "localhost:5173", cookie }
    }));
    expect(getResponse.status).toBe(200);
    const getHtml = await getResponse.text();
    expect(getHtml).toContain("Invited Example Distributors");
    expect(getHtml).toContain("Accept invitation");

    const postResponse = await exports.default.fetch(new Request(`${BASE}/accept-invitation?invitationId=${id}`, {
      method: "POST",
      headers: { host: "localhost:5173", cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ invitationId: id }).toString()
    }));
    expect(postResponse.status).toBe(200);
    expect(await postResponse.text()).toContain("Invitation accepted");

    const membership = await env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?")
      .bind(ORG_ID, userId).first<{ role: string }>();
    expect(membership?.role).toBe("manager");

    const invitation = await env.AUTH_DB.prepare("SELECT status FROM invitation WHERE id = ?").bind(id).first<{ status: string }>();
    expect(invitation?.status).toBe("accepted");

    const active = await env.AUTH_DB.prepare(
      "SELECT activeOrganizationId FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1"
    ).bind(userId).first<{ activeOrganizationId: string | null }>();
    expect(active?.activeOrganizationId).toBe(ORG_ID);
  }, 30_000);

  it("shows a switch-account action instead of a Sign-in loop when signed in with the wrong email", async () => {
    const { cookie } = await signUp("Wrong Account", "wrong-account@example.test");
    const id = "inv-wrong-email-1";
    await insertInvitation(id, "intended-person@example.test");

    const response = await exports.default.fetch(new Request(`${BASE}/accept-invitation?invitationId=${id}`, {
      headers: { host: "localhost:5173", cookie }
    }));
    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain("wrong-account@example.test");
    expect(html).toContain("intended-person@example.test");
    expect(html).toContain("Sign out and switch account");
    expect(html).toContain("/api/auth/sign-out");
    expect(html).not.toContain(">Sign in</a>");
  }, 20_000);

  it("returns a non-looping 400 for an already-accepted invitation", async () => {
    const email = "second-invitee@example.test";
    const { cookie, userId } = await signUp("Second Invitee", email);
    const id = "inv-already-accepted-1";
    await insertInvitation(id, email);

    await exports.default.fetch(new Request(`${BASE}/accept-invitation?invitationId=${id}`, {
      method: "POST",
      headers: { host: "localhost:5173", cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ invitationId: id }).toString()
    }));

    const again = await exports.default.fetch(new Request(`${BASE}/accept-invitation?invitationId=${id}`, {
      headers: { host: "localhost:5173", cookie }
    }));
    expect(again.status).toBe(400);
    const html = await again.text();
    expect(html).not.toContain(">Sign in</a>");

    const rows = await env.AUTH_DB.prepare("SELECT COUNT(*) AS n FROM member WHERE organizationId = ? AND userId = ?")
      .bind(ORG_ID, userId).first<{ n: number }>();
    expect(rows?.n).toBe(1);
  }, 30_000);

  it("navigates to the callback after sign-up instead of reloading the sign-in page", async () => {
    const response = await exports.default.fetch(new Request(`${BASE}/sign-in?redirect=%2Faccept-invitation%3FinvitationId%3Dabc&mode=signup`, {
      headers: { host: "localhost:5173" }
    }));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("location.assign(result.url||callbackPath)");
    expect(html).not.toContain("location.reload()");
    expect(html).toContain("'signup'");
  }, 20_000);
});
