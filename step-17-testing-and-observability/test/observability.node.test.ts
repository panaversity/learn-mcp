// Step 17 observability. Structured JSON tool-call logging: every tool call logged; NO secrets/PII; error type
// only; never arguments/results. Custom spans around DB/queue/workflow. Pure + runtime-free (node pool).
import { describe, expect, it, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { instrumentServer } from "../src/observability/instrument-server.js";
import { setLogSink, scrub, errorTypeOf, withSpan } from "../src/observability/observability.js";

let lines: string[] = [];
afterEach(() => { setLogSink(null); lines = []; });

function capture() { lines = []; setLogSink((l) => lines.push(l)); }

async function call(server: McpServer, name: string, args: Record<string, unknown>) {
  const reg = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
  return (server as unknown as { executeToolHandler(t: unknown, a: unknown, c: unknown): Promise<any> }).executeToolHandler(reg[name], args, {});
}

describe("scrub redaction (no secrets/PII)", () => {
  it("redacts secret/PII keys recursively", () => {
    const out = scrub({
      ok: "keep",
      password: "x", api_key: "x", apiKey: "x", token: "x", authorization: "x", secret: "x", cookie: "x",
      connection_string: "x", credential: "x", email: "a@b.c", phone: "1", address: "x", private_key: "x",
      nested: { token: "x", userId: "u1", list: [{ secret: "x", ok: 1 }] },
    }) as Record<string, any>;
    expect(out.ok).toBe("keep");
    for (const k of ["password", "api_key", "apiKey", "token", "authorization", "secret", "cookie", "connection_string", "credential", "email", "phone", "address", "private_key"]) expect(out[k]).toBe("[redacted]");
    expect(out.nested.token).toBe("[redacted]");
    expect(out.nested.userId).toBe("u1");
    expect(out.nested.list[0].secret).toBe("[redacted]");
    expect(out.nested.list[0].ok).toBe(1);
  });
  it("caps depth + string length", () => {
    const deep = scrub({ a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }) as any;
    expect(JSON.stringify(deep)).toContain("[truncated]");
    expect((scrub("x".repeat(1000)) as string).length).toBeLessThan(600);
  });
});

describe("errorTypeOf: type only, never message", () => {
  it("returns class name; never leaks message", () => {
    class MyErr extends Error { constructor(m: string) { super(m); this.name = "MyErr"; } }
    expect(errorTypeOf(new MyErr("secret data row"))).toBe("MyErr");
    expect(errorTypeOf(new MyErr("secret data row"))).not.toContain("secret");
    expect(errorTypeOf("string error with secret")).toBe("StringError");
    expect(errorTypeOf(null)).toBe("UnknownError");
  });
});

describe("instrumented MCP server: every tool call structured-logged", () => {
  function makeServer(onCall?: () => Promise<unknown>) {
    const server = new McpServer({ name: "obs", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    instrumentServer(server, { userId: "user-one", orgId: "org-one" });
    server.registerTool("demo", {
      title: "Demo", description: "demo",
      inputSchema: z.object({ q: z.string(), secretField: z.string().optional() }).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
    }, async () => { if (onCall) await onCall(); return { content: [{ type: "text" as const, text: "done" }], structuredContent: { ok: true } }; });
    return server;
  }

  it("emits one mcp.tool_call with tool/userId/duration/result/errorType; NOT args/results", async () => {
    capture();
    const server = makeServer();
    await call(server, "demo", { q: "hello", secretField: "TOPSECRET" });
    const toolLines = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "mcp.tool_call");
    expect(toolLines).toHaveLength(1);
    const rec = toolLines[0];
    expect(rec.tool).toBe("demo");
    expect(rec.userId).toBe("user-one");
    expect(rec.orgId).toBe("org-one");
    expect(typeof rec.durationMs).toBe("number");
    expect(rec.result).toBe("ok");
    expect(rec.errorType).toBeNull();
    expect(typeof rec.requestId).toBe("string");
    // no arguments, no results, no secrets
    const raw = JSON.stringify(rec);
    expect(raw).not.toContain("hello");
    expect(raw).not.toContain("TOPSECRET");
    expect(raw).not.toContain("secretField");
    expect(raw).not.toContain("structuredContent");
    expect(raw).not.toContain('"q"'); // arg name not logged
    expect(raw).toBe(lines.find((l) => l.includes("mcp.tool_call")));
  });

  it("error tool result -> result:'error'; thrown -> logged + rethrown; errorType is class name", async () => {
    capture();
    const server = new McpServer({ name: "obs", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    instrumentServer(server, { userId: "user-one", orgId: null });
    server.registerTool("boom", { title: "t", description: "d", inputSchema: z.object({}).strict() }, async () => { throw new Error("secret-in-message"); });
    await expect(call(server, "boom", {})).rejects.toThrow("secret-in-message"); // rethrown unchanged
    const rec = lines.map((l) => JSON.parse(l)).find((r) => r.event === "mcp.tool_call");
    expect(rec.result).toBe("error");
    expect(rec.errorType).toBe("Error");
    expect(JSON.stringify(rec)).not.toContain("secret-in-message"); // message never logged
    expect(rec.orgId).toBeNull();
  });

  it("never logs secrets in any emitted field", async () => {
    capture();
    const server = makeServer(async () => {});
    await call(server, "demo", { q: "sk-ant-SECRET-KEY-12345" });
    for (const l of lines) {
      expect(l).not.toContain("sk-ant-SECRET-KEY-12345");
    }
  });
});

describe("withSpan custom spans (db/queue/workflow)", () => {
  it("emits span.start + span.end with duration + status; scrubs attrs; rethrows", async () => {
    capture();
    const v = await withSpan("db.transaction", { db: "postgres", token: "x", note: "hi" }, async () => 42);
    expect(v).toBe(42);
    const events = lines.map((l) => JSON.parse(l));
    const start = events.find((e) => e.event === "span.start");
    const end = events.find((e) => e.event === "span.end");
    expect(start.span).toBe("db.transaction");
    expect(start.db).toBe("postgres");
    expect(start.token).toBe("[redacted]");
    expect(end.status).toBe("ok");
    expect(typeof end.durationMs).toBe("number");
    expect(end.spanId).toBe(start.spanId);

    capture();
    await expect(withSpan("queue.send", {}, async () => { throw new Error("nope"); })).rejects.toThrow("nope");
    const errEnd = lines.map((l) => JSON.parse(l)).find((e) => e.event === "span.end");
    expect(errEnd.status).toBe("error");
    expect(errEnd.errorType).toBe("Error");
    expect(errEnd.span).toBe("queue.send");
  });
});
