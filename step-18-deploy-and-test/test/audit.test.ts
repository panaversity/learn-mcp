import { describe, expect, it } from "vitest";
import { auditOutcome, auditToolName } from "../src/audit";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function sseResponse(body: unknown): Response {
  return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
    headers: { "content-type": "text/event-stream" }
  });
}

describe("auditToolName", () => {
  it("reads the tool name of a tools/call body", () => {
    expect(auditToolName({ method: "tools/call", params: { name: "list_orders" } })).toBe("list_orders");
  });

  it("returns null for any other method or a non-object body", () => {
    expect(auditToolName({ method: "tools/list", params: {} })).toBeNull();
    expect(auditToolName(null)).toBeNull();
    expect(auditToolName("tools/call")).toBeNull();
    expect(auditToolName([{ method: "tools/call" }])).toBeNull();
  });

  it("falls back to unknown and caps the name at 100 characters", () => {
    expect(auditToolName({ method: "tools/call", params: {} })).toBe("unknown");
    expect(auditToolName({ method: "tools/call", params: { name: "x".repeat(150) } })).toHaveLength(100);
  });
});

describe("auditOutcome", () => {
  it("classifies a successful result as ok", async () => {
    expect(await auditOutcome(jsonResponse({ jsonrpc: "2.0", id: 1, result: { content: [] } }))).toBe("ok");
  });

  it("classifies a tool error, an input request and a protocol error", async () => {
    expect(await auditOutcome(jsonResponse({ result: { isError: true } }))).toBe("tool_error");
    expect(await auditOutcome(jsonResponse({ result: { resultType: "input_required" } }))).toBe("input_required");
    expect(await auditOutcome(jsonResponse({ error: { code: -32602, message: "bad params" } }))).toBe("protocol_error");
  });

  it("treats 401 and 403 responses as protocol errors", async () => {
    expect(await auditOutcome(jsonResponse({ error: "unauthorized" }, 401))).toBe("protocol_error");
    expect(await auditOutcome(jsonResponse({ error: "forbidden" }, 403))).toBe("protocol_error");
  });

  it("reads the data line of an SSE response", async () => {
    expect(await auditOutcome(sseResponse({ result: { content: [] } }))).toBe("ok");
  });

  it("takes the first message of a batch response", async () => {
    expect(await auditOutcome(jsonResponse([{ result: { isError: true } }]))).toBe("tool_error");
  });

  it("returns protocol_error for an empty, unparseable or resultless body", async () => {
    expect(await auditOutcome(new Response(""))).toBe("protocol_error");
    expect(await auditOutcome(new Response("not json", { headers: { "content-type": "application/json" } }))).toBe("protocol_error");
    expect(await auditOutcome(jsonResponse({ jsonrpc: "2.0", id: 1 }))).toBe("protocol_error");
  });
});
