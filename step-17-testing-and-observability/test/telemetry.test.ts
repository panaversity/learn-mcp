import { afterEach, describe, expect, it, vi } from "vitest";
import { logToolCall, withSpan } from "../src/telemetry";

describe("logToolCall", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes one JSON line with the allowed fields only", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logToolCall({ tool: "list_orders", orgId: "org-1", userId: "user-1", durationMs: 12.6, result: "ok" });
    expect(spy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(entry).toEqual({
      event: "tool_call",
      tool: "list_orders",
      orgId: "org-1",
      userId: "user-1",
      durationMs: 13,
      result: "ok",
      errorType: null
    });
  });

  it("names the error type for a failed call, rounds up and has no argument field", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logToolCall({ tool: "create_order", orgId: "org-1", userId: "user-1", durationMs: -3, result: "tool_error" });
    const entry = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(entry.errorType).toBe("tool_error");
    expect(entry.durationMs).toBe(0);
    expect(Object.keys(entry).sort()).toEqual(["durationMs", "errorType", "event", "orgId", "result", "tool", "userId"]);
  });
});

describe("withSpan", () => {
  it("returns the operation's value", async () => {
    await expect(withSpan("test.span", { "test.key": "value" }, async () => 42)).resolves.toBe(42);
  });

  it("rethrows the operation's error", async () => {
    await expect(withSpan("test.span", {}, async () => {
      throw new Error("boom");
    })).rejects.toThrow("boom");
  });
});
