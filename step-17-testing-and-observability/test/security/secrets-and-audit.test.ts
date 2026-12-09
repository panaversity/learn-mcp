import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorCode } from "../../src/security/redact";
import { userStateFor } from "../../src/state";
import { REQUEST_LIMIT } from "../../src/state/user-state";
import { callTool, postMcp, readBody } from "../helpers/mcp";
import { signIn } from "../helpers/sign-in";

// Step 16, prompt 6 (SECURITY.md R8, R9, R10): no secret in results or logs,
// a per-user request limit, the sign-in limit, and one audit line per tool call.

const ORIGIN = "http://localhost:8787"; // matches BETTER_AUTH_URL in vitest.config.ts

/** Everything the Worker logs while `run` runs, one string per console call. */
async function captureLogs(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  const spies = [vi.spyOn(console, "log").mockImplementation(keep), vi.spyOn(console, "warn").mockImplementation(keep), vi.spyOn(console, "error").mockImplementation(keep)];
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines;
}

type AuditLine = { event: "audit"; at: string; org_id: string | null; user_id: string | null; request_id: string | null; tool: string; outcome: string; duration_ms?: number; error_type?: string };

function auditLines(lines: string[]): AuditLine[] {
  return lines.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as { event?: string };
      return parsed.event === "audit" ? [parsed as AuditLine] : [];
    } catch {
      return [];
    }
  });
}

/** A sign-in attempt from a fixed IP, with a wrong password. Returns the HTTP status. */
async function wrongPassword(ip: string, email: string): Promise<number> {
  const response = await exports.default.fetch(
    new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ email, password: "not-the-right-password" }),
    }),
  );
  await response.body?.cancel();
  return response.status;
}

describe("secrets never reach a result or a log", () => {
  it("the bearer token and the server's secrets appear in no tool result and no log line", async () => {
    const user = await signIn("Secrets Check");
    const secrets = [user.token, env.BETTER_AUTH_SECRET, env.CONFIRM_STATE_KEY];
    const results: string[] = [];
    const logs = await captureLogs(async () => {
      results.push(JSON.stringify(await callTool(user.token, "get_current_user")));
      results.push(JSON.stringify(await callTool(user.token, "list_company_members")));
      // A destructive tool's confirmation request carries a sealed token, sealed WITH the key, never the key.
      results.push(JSON.stringify(await callTool(user.token, "remove_member", { email: user.email })));
      // A refused token: 401, and the token it was given is not echoed or logged.
      const refused = await postMcp(`${user.token}x`, "tools/list");
      expect(refused.status).toBe(401);
      results.push(await refused.text(), JSON.stringify([...refused.headers]));
    });
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(20);
      for (const text of [...results, ...logs]) expect(text).not.toContain(secret);
    }
  }, 60_000);

  it("an error's log line keeps only its code, never a message that could quote data", () => {
    const duplicate = Object.assign(new Error('duplicate key value violates unique constraint "customers_email" Key (org_id, email)=(org1, pat@example.com) already exists'), { code: "23505" });
    expect(errorCode(duplicate)).toBe("23505");
    expect(errorCode(new TypeError("fetch https://example.com/?token=abc failed"))).toBe("TypeError");
    expect(errorCode("postgres://owner:password@host/db")).toBe("unknown");
  });
});

describe("the audit log", () => {
  it("writes one line per tool call: who, which tool, when and how it ended, with no arguments or personal data", async () => {
    const user = await signIn("Audit Writer");
    const member = await signIn("Audit Member", { joinOrgId: user.orgId });
    const logs = await captureLogs(async () => {
      await callTool(user.token, "get_current_user");
      await callTool(user.token, "remove_member", { email: member.email }); // asks to confirm
    });
    const lines = auditLines(logs);
    const tools = lines.map((line) => `${line.tool}:${line.outcome}`);
    expect(tools).toContain("get_current_user:ok");
    expect(tools).toContain("remove_member:confirmation_needed");
    for (const line of lines) {
      expect(line).toMatchObject({ org_id: user.orgId, user_id: user.userId });
      expect(line.request_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(Date.parse(line.at)).not.toBeNaN();
      expect(typeof line.duration_ms).toBe("number");
      // Only these fields: no arguments, results, names or emails.
      expect(Object.keys(line).sort()).toEqual(["at", "duration_ms", "event", "org_id", "outcome", "request_id", "tool", "user_id"]);
      expect(JSON.stringify(line)).not.toContain(user.email);
      expect(JSON.stringify(line)).not.toContain(member.email);
    }
  }, 60_000);

  // Step 17 (OBSERVABILITY.md): the same line says what kind of failure, from
  // a fixed vocabulary, and only when the call didn't succeed.
  it("adds error_type to a line whose call failed, and nothing else", async () => {
    const user = await signIn("Audit Errors");
    const logs = await captureLogs(async () => {
      const res = await callTool(user.token, "list_orders", { from: "2026-12-01", to: "2026-11-01" });
      expect(res.result?.isError).toBe(true);
    });
    const line = auditLines(logs).find((l) => l.tool === "list_orders");
    expect(line).toMatchObject({ outcome: "error", error_type: "tool_error" });
    expect(Object.keys(line!).sort()).toEqual(["at", "duration_ms", "error_type", "event", "org_id", "outcome", "request_id", "tool", "user_id"]);
    expect(JSON.stringify(line)).not.toContain("2026-12-01");
  }, 60_000);

  it("records a refused token with no user, and a missing scope as forbidden", async () => {
    const reader = await signIn("Audit Reader", { scope: "offline_access stockroom:read" });
    const logs = await captureLogs(async () => {
      expect((await postMcp("not-a-token", "tools/call", { name: "get_current_user", arguments: {} }, "get_current_user")).status).toBe(401);
      expect((await postMcp(reader.token, "tools/call", { name: "clear_draft", arguments: {} }, "clear_draft")).status).toBe(403);
    });
    const lines = auditLines(logs);
    expect(lines).toContainEqual(expect.objectContaining({ tool: "get_current_user", outcome: "unauthenticated", user_id: null, org_id: null }));
    expect(lines).toContainEqual(expect.objectContaining({ tool: "clear_draft", outcome: "forbidden", user_id: reader.userId, org_id: reader.orgId }));
    expect(logs.join("\n")).not.toContain("not-a-token");
  }, 60_000);
});

describe("rate limits", () => {
  it(`refuses a user's request ${REQUEST_LIMIT + 1} in a minute with 429 and Retry-After, and only that user`, async () => {
    const busy = await signIn("Busy User");
    const other = await signIn("Other User", { joinOrgId: busy.orgId });
    // Use up the minute's slots directly in the user's Durable Object, rather than make 120 real calls.
    const state = userStateFor(busy);
    for (let i = 0; i < REQUEST_LIMIT; i++) expect((await state.takeRequestSlot()).ok).toBe(true);

    const logs = await captureLogs(async () => {
      const refused = await postMcp(busy.token, "tools/list");
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
      const body = (await readBody(refused)) as { error?: { message: string } };
      expect(body.error?.message).toContain("Rate limit reached");
    });
    expect(auditLines(logs)).toContainEqual(expect.objectContaining({ tool: "tools/list", outcome: "rate_limited", user_id: busy.userId }));

    // Someone else in the same company still gets through: the limit is per user.
    expect((await postMcp(other.token, "tools/list")).status).toBe(200);
  }, 60_000);

  it("Better Auth allows 3 sign-in attempts per 10 seconds from one address, then 429", async () => {
    const ip = `192.0.2.${1 + Math.floor(Math.random() * 254)}`; // TEST-NET-1, never routed
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push(await wrongPassword(ip, "nobody@example.com"));
    expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true);
    expect(statuses[3]).toBe(429);
  }, 60_000);
});
