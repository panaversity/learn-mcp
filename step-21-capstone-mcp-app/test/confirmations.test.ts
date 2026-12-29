import { exports, env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { auth, resource } from "../src/auth";
import { CONFIRMATION_TTL_SECONDS } from "../src/confirmations";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";

const OWNER_A = "confirm-owner-a";
const STAFF_A = "confirm-staff-a";
const OWNER_B = "confirm-owner-b";
const ORG_A = "confirm-org-a";
const ORG_B = "confirm-org-b";

let ownerTokenA = "";
let staffTokenA = "";
let ownerTokenB = "";

type McpBody = {
  result?: {
    resultType?: string;
    requestState?: string;
    inputRequests?: Record<string, { method?: string; params?: { message?: string; requestedSchema?: unknown } }>;
    content?: Array<{ text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
  error?: { code?: number; message?: string };
};

async function createToken(sub: string, orgId: string): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub, orgId, aud: resource, azp: "step21-vitest", iss: issuer, scope: "inventory:read inventory:write" } }
  });
  return signed.token;
}

const ENVELOPE = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step17-vitest", version: "0.0.0" }
};

async function call(
  method: string,
  params: Record<string, unknown>,
  asToken: string,
  capabilities: Record<string, unknown> = { elicitation: { form: {} } }
): Promise<{ status: number; headers: Headers; body: McpBody }> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      authorization: `Bearer ${asToken}`
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params: {
        ...params,
        _meta: {
          ...ENVELOPE,
          "io.modelcontextprotocol/clientCapabilities": capabilities
        }
      }
    })
  }));
  const text = await response.text();
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return { status: response.status, headers: response.headers, body: data ? JSON.parse(data) as McpBody : {} };
}

async function addMember(orgId: string, userId: string, email: string, role = "staff"): Promise<void> {
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(userId, email, email, 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind(`member-${userId}`, orgId, userId, role, now).run();
}

async function isMember(orgId: string, userId: string): Promise<boolean> {
  const row = await env.AUTH_DB.prepare("SELECT COUNT(*) AS n FROM member WHERE organizationId = ? AND userId = ?")
    .bind(orgId, userId).first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

let target = 0;
/** A fresh member of company A to remove, so each test starts from the same state. */
async function freshTarget(label: string): Promise<{ userId: string; email: string }> {
  target += 1;
  const userId = `confirm-target-${label}-${target}`;
  const email = `${label}-${target}@example.test`;
  await addMember(ORG_A, userId, email);
  return { userId, email };
}

function removeParams(email: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: "remove_member", arguments: { email }, ...extra };
}

function accepted(confirm: string): Record<string, unknown> {
  return { confirm: { action: "accept", content: { confirm } } };
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  for (const [orgId, name] of [[ORG_A, "Confirm Company A"], [ORG_B, "Confirm Company B"]] as const) {
    await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
      .bind(orgId, name, orgId, now).run();
  }
  await addMember(ORG_A, OWNER_A, "confirm-owner-a@example.test", "owner");
  await addMember(ORG_A, STAFF_A, "confirm-staff-a@example.test", "staff");
  await addMember(ORG_B, OWNER_B, "confirm-owner-b@example.test", "owner");
  ownerTokenA = await createToken(OWNER_A, ORG_A);
  staffTokenA = await createToken(STAFF_A, ORG_A);
  ownerTokenB = await createToken(OWNER_B, ORG_B);
});

describe("destructive tool confirmations", () => {
  it("asks before removing a member and changes nothing yet", async () => {
    const { userId, email } = await freshTarget("ask");
    const first = await call("tools/call", removeParams(email), ownerTokenA);

    expect(first.body.result?.resultType).toBe("input_required");
    expect(typeof first.body.result?.requestState).toBe("string");
    const request = first.body.result?.inputRequests?.confirm;
    expect(request?.method).toBe("elicitation/create");
    expect(request?.params?.message).toContain(email);
    expect(request?.params?.message).toContain("cannot be undone");
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("completes when the user types the member's email", async () => {
    const { userId, email } = await freshTarget("accept");
    const first = await call("tools/call", removeParams(email), ownerTokenA);
    const requestState = first.body.result?.requestState;

    const retry = await call("tools/call", removeParams(email, { requestState, inputResponses: accepted(email) }), ownerTokenA);
    expect(retry.body.result?.isError).not.toBe(true);
    expect(retry.body.result?.content?.[0]?.text).toContain("Removed");
    expect(await isMember(ORG_A, userId)).toBe(false);
  });

  it("refuses the wrong typed word and changes nothing", async () => {
    const { userId, email } = await freshTarget("wrong-word");
    const first = await call("tools/call", removeParams(email), ownerTokenA);

    const retry = await call("tools/call", removeParams(email, { requestState: first.body.result?.requestState, inputResponses: accepted("not-the-email") }), ownerTokenA);
    expect(retry.body.result?.isError).toBe(true);
    expect(retry.body.result?.content?.[0]?.text).toContain("Nothing was changed");
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("refuses a declined elicitation", async () => {
    const { userId, email } = await freshTarget("decline");
    const first = await call("tools/call", removeParams(email), ownerTokenA);

    const retry = await call("tools/call", removeParams(email, {
      requestState: first.body.result?.requestState,
      inputResponses: { confirm: { action: "decline" } }
    }), ownerTokenA);
    expect(retry.body.result?.isError).toBe(true);
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("refuses a retry whose requestState is missing", async () => {
    const { email } = await freshTarget("missing");
    await call("tools/call", removeParams(email), ownerTokenA);

    const retry = await call("tools/call", removeParams(email, { inputResponses: accepted(email) }), ownerTokenA);
    expect(retry.body.result?.isError).toBe(true);
    expect(retry.body.result?.content?.[0]?.text).toContain("missing its requestState");
  });

  it("refuses a changed requestState", async () => {
    const { userId, email } = await freshTarget("tampered");
    const first = await call("tools/call", removeParams(email), ownerTokenA);
    const state = first.body.result?.requestState ?? "";
    const index = Math.floor(state.length / 2);
    const flipped = state.slice(0, index) + (state[index] === "A" ? "B" : "A") + state.slice(index + 1);

    const retry = await call("tools/call", removeParams(email, { requestState: flipped, inputResponses: accepted(email) }), ownerTokenA);
    expect(retry.body.error?.code).toBe(-32602);
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("refuses an expired requestState", async () => {
    const { userId, email } = await freshTarget("expired");
    const first = await call("tools/call", removeParams(email), ownerTokenA);
    expect(typeof first.body.result?.requestState).toBe("string");

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(Date.now() + (CONFIRMATION_TTL_SECONDS + 10) * 1000));
      const retry = await call("tools/call", removeParams(email, { requestState: first.body.result?.requestState, inputResponses: accepted(email) }), ownerTokenA);
      expect(retry.body.error?.code).toBe(-32602);
    } finally {
      vi.useRealTimers();
    }
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("refuses a requestState replayed by a user from another company", async () => {
    const { userId, email } = await freshTarget("other-company");
    const first = await call("tools/call", removeParams(email), ownerTokenA);
    expect(typeof first.body.result?.requestState).toBe("string");

    const retry = await call("tools/call", removeParams(email, { requestState: first.body.result?.requestState, inputResponses: accepted(email) }), ownerTokenB);
    expect(retry.body.error?.code).toBe(-32602);
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("refuses a requestState replayed by another user of the same company", async () => {
    const { userId, email } = await freshTarget("other-user");
    const first = await call("tools/call", removeParams(email), ownerTokenA);

    const retry = await call("tools/call", removeParams(email, { requestState: first.body.result?.requestState, inputResponses: accepted(email) }), staffTokenA);
    expect(retry.body.error?.code).toBe(-32602);
    expect(await isMember(ORG_A, userId)).toBe(true);
  });

  it("falls back to a sealed token for clients without elicitation", async () => {
    const { email } = await freshTarget("fallback-sealed");
    const first = await call("tools/call", removeParams(email), ownerTokenA, {});
    expect(first.body.result?.resultType).not.toBe("input_required");
    const text = first.body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("Confirmation required");
    const token = /confirmationToken:\n(\S+)/.exec(text)?.[1];
    expect(token).toBeTruthy();

    const retry = await call("tools/call", { name: "remove_member", arguments: { email, confirmationToken: token } }, ownerTokenA, {});
    expect(retry.body.result?.isError).not.toBe(true);
  });

  it("refuses a fallback token reused with different arguments", async () => {
    const { email: emailA } = await freshTarget("fallback-a");
    const { email: emailB } = await freshTarget("fallback-b");
    const first = await call("tools/call", removeParams(emailA), ownerTokenA, {});
    const token = /confirmationToken:\n(\S+)/.exec(first.body.result?.content?.[0]?.text ?? "")?.[1];
    expect(token).toBeTruthy();

    const retry = await call("tools/call", { name: "remove_member", arguments: { email: emailB, confirmationToken: token } }, ownerTokenA, {});
    expect(retry.body.result?.isError).toBe(true);
    expect(retry.body.result?.content?.[0]?.text).toContain("different tool or arguments");
  });

  it("refuses a fallback token replayed by a user from another company", async () => {
    const { email } = await freshTarget("fallback-company");
    const first = await call("tools/call", removeParams(email), ownerTokenA, {});
    const token = /confirmationToken:\n(\S+)/.exec(first.body.result?.content?.[0]?.text ?? "")?.[1];
    expect(token).toBeTruthy();

    const retry = await call("tools/call", { name: "remove_member", arguments: { email, confirmationToken: token } }, ownerTokenB, {});
    expect(retry.body.result?.isError).toBe(true);
    expect(retry.body.result?.content?.[0]?.text).toContain("invalid or has expired");
  });
});
