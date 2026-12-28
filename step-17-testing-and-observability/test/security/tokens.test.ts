import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { getAuth } from "../../src/auth/auth";
import { rpc } from "../helpers/skills";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 16, prompt 3 (SECURITY.md: tokens). Every token here is signed with the
// server's OWN keys, exactly like a real one, and is wrong in one way only.
// That is the realistic attack: all steps share one sign-in database and so
// one set of signing keys, so a token Better Auth issued for learn-mcp-step-15
// has a perfectly good signature. Only the claims say it isn't for us.

const ORIGIN = "http://localhost:8787"; // BETTER_AUTH_URL in vitest.config.ts
const OUR_AUDIENCE = `${ORIGIN}/mcp`;
const OUR_ISSUER = `${ORIGIN}/api/auth`;

type Claims = Record<string, unknown>;

/** The claims inside a real access token (the middle part of the JWT). */
function claimsOf(token: string): Claims {
  const part = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "="))) as Claims;
}

/** Signs `claims` with the server's real signing key. */
async function forge(claims: Claims): Promise<string> {
  const { token } = await getAuth().api.signJWT({ body: { payload: claims } });
  return token;
}

/** A copy of `claims` without one claim. */
function without(name: string, claims: Claims): Claims {
  const copy = { ...claims };
  delete copy[name];
  return copy;
}

/** Calls get_current_user over HTTP with `token`. */
function call(token: string): Promise<Response> {
  return exports.default.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "get_current_user",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
          name: "get_current_user",
          arguments: {},
        },
      }),
    }),
  );
}

/** A refusal must be 401, say why in the WWW-Authenticate header, and point at where to sign in. */
async function expect401(res: Response): Promise<void> {
  expect(res.status).toBe(401);
  const challenge = res.headers.get("www-authenticate") ?? "";
  expect(challenge).toMatch(/^Bearer /);
  expect(challenge).toContain('error="invalid_token"');
  expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
}

describe("every /mcp token is checked for issuer, audience and expiry", () => {
  let user: SignedIn;
  let real: Claims;
  const now = () => Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    user = await signIn("Token Checks");
    real = claimsOf(user.token);
  }, 60_000);

  it("the real token's claims name this server as audience and issuer", () => {
    expect(real.aud === OUR_AUDIENCE || (Array.isArray(real.aud) && real.aud.includes(OUR_AUDIENCE))).toBe(true);
    expect(real.iss).toBe(OUR_ISSUER);
    expect(real.org_id).toBe(user.orgId);
  });

  it("a token re-signed with the same claims works (so the refusals below are about the claim, not the signing)", async () => {
    const res = await call(await forge({ ...real, iat: now(), exp: now() + 300 }));
    expect(res.status).toBe(200);
  });

  it("refuses a token issued for another MCP server (wrong audience), such as an earlier step", async () => {
    const step15 = await forge({ ...real, aud: "https://learn-mcp-step-15.example.workers.dev/mcp", iat: now(), exp: now() + 300 });
    await expect401(await call(step15));
    await expect401(await call(await forge(without("aud", { ...real, iat: now(), exp: now() + 300 }))));
  });

  it("refuses a token from another issuer", async () => {
    await expect401(await call(await forge({ ...real, iss: "https://learn-mcp-step-15.example.workers.dev/api/auth", iat: now(), exp: now() + 300 })));
  });

  it("refuses an expired token", async () => {
    await expect401(await call(await forge({ ...real, iat: now() - 7200, exp: now() - 60 })));
  });

  it("refuses a token that doesn't say which app it was issued to (no azp)", async () => {
    await expect401(await call(await forge(without("azp", { ...real, iat: now(), exp: now() + 300 }))));
  });

  it("refuses a token signed with a key that isn't ours", async () => {
    const [header, payload] = user.token.split(".");
    await expect401(await call(`${header}.${payload}.${"A".repeat(86)}`));
  });

  it("refuses a valid token for a company the user doesn't belong to (403, not 401: the token is fine)", async () => {
    const outsider = await signIn("Token Outsider");
    const res = await call(await forge({ ...real, org_id: outsider.orgId, iat: now(), exp: now() + 300 }));
    expect(res.status).toBe(403);
  });

  it("refuses a valid token with no company in it (403)", async () => {
    expect((await call(await forge(without("org_id", { ...real, iat: now(), exp: now() + 300 })))).status).toBe(403);
  });
});

/** Calls `tool` over HTTP with `token`, returning the raw response. */
function callNamed(token: string, tool: string, args: Record<string, unknown> = {}): Promise<Response> {
  return exports.default.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": tool,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }, name: tool, arguments: args },
      }),
    }),
  );
}

/** A 403 that tells the client which scope to ask the user for. */
function expectScopeChallenge(res: Response, scope: string): void {
  expect(res.status).toBe(403);
  const challenge = res.headers.get("www-authenticate") ?? "";
  expect(challenge).toContain('error="insufficient_scope"');
  expect(challenge).toContain(`scope="${scope}"`);
  expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
}

describe("scopes per tool: what this connection may do (SECURITY.md R5)", () => {
  it("advertises our scopes, and the 401 asks for all three plus a refresh token (ChatGPT can't step up to admin later)", async () => {
    const metadata = (await (await exports.default.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json()) as { scopes_supported?: string[] };
    expect(metadata.scopes_supported).toEqual(expect.arrayContaining(["stockroom:read", "stockroom:write", "stockroom:admin"]));
    const res = await callNamed("", "get_current_user");
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('scope="offline_access stockroom:read stockroom:write stockroom:admin"');
  });

  it("a token without stockroom:read is refused for every call, with a 403 naming the scope", async () => {
    const old = await signIn("Scope Old Token", { scope: "openid profile email offline_access" });
    expectScopeChallenge(await callNamed(old.token, "get_current_user"), "stockroom:read");
  }, 60_000);

  it("a read-only connection can read but not write, even for an admin", async () => {
    const reader = await signIn("Scope Reader", { scope: "offline_access stockroom:read" });
    expect((await callNamed(reader.token, "get_current_user")).status).toBe(200);
    expectScopeChallenge(await callNamed(reader.token, "clear_draft"), "stockroom:write");
    expectScopeChallenge(await callNamed(reader.token, "update_company_settings", { currency: "EUR" }), "stockroom:admin");
  }, 60_000);

  it("a read-and-write connection (what apps ask for first) can write but must step up for admin tools", async () => {
    const writer = await signIn("Scope Writer", { scope: "offline_access stockroom:read stockroom:write" });
    const cleared = await callNamed(writer.token, "clear_draft");
    expect(cleared.status).toBe(200);
    expectScopeChallenge(await callNamed(writer.token, "invite_member", { email: "someone@example.com" }), "stockroom:admin");
  }, 60_000);

  it("the admin scope doesn't make a member an admin: the role in the database still decides", async () => {
    const admin = await signIn("Scope Role Admin");
    const member = await signIn("Scope Role Member", { joinOrgId: admin.orgId }); // all scopes, member role
    const res = await callNamed(member.token, "invite_member", { email: "someone@example.com" });
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.text())).toContain("Forbidden (403)");
  }, 60_000);

  it("tasks/cancel needs write, and events/subscribe needs admin, as JSON-RPC errors naming the scope", async () => {
    const reader = await signIn("Scope Methods Reader", { scope: "offline_access stockroom:read" });
    const taskId = crypto.randomUUID();
    const cancel = await rpc(reader.token, "tasks/cancel", { taskId }, taskId); // the Mcp-Name header carries the task id
    expect(cancel.error).toMatchObject({ code: -32003 });
    expect(cancel.error!.message).toContain("stockroom:write");
    const subscribe = await rpc(reader.token, "events/subscribe", {
      name: "order.created",
      delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" },
    });
    expect(subscribe.error).toMatchObject({ code: -32003 });
    expect(subscribe.error!.message).toContain("stockroom:admin");
  }, 60_000);
});

describe("only admins may send the company's events to a webhook (SECURITY.md R7)", () => {
  it("refuses events/subscribe from a member with a 403-style error, before looking at the URL", async () => {
    const admin = await signIn("Webhook Admin");
    const member = await signIn("Webhook Member", { joinOrgId: admin.orgId });
    const res = await rpc(member.token, "events/subscribe", {
      name: "order.created",
      delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" },
    });
    expect(res.error).toMatchObject({ code: -32003 });
    expect(res.error!.message).toContain("Forbidden (403)");
    // Members can still poll.
    const polled = await rpc(member.token, "events/poll", { name: "order.created", cursor: null });
    expect(polled.error).toBeUndefined();
  }, 60_000);
});
