import { afterEach, describe, expect, it, vi } from "vitest";
import { logJob, logToolCall, observeJob, withSpan } from "../src/telemetry";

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

describe("background job telemetry", () => {
  afterEach(() => vi.restoreAllMocks());

  it("records a completed job as structured JSON", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(observeJob("inventory_import", 3, async () => 42)).resolves.toBe(42);
    expect(JSON.parse(String(spy.mock.calls[0]?.[0]))).toMatchObject({
      event: "background_job", job: "inventory_import", count: 3, outcome: "completed", durationMs: expect.any(Number)
    });
  });

  it("records failures and preserves the error", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(observeJob("event_delivery", 1, async () => { throw new Error("unavailable"); })).rejects.toThrow("unavailable");
    expect(JSON.parse(String(spy.mock.calls[0]?.[0]))).toMatchObject({ event: "background_job", job: "event_delivery", outcome: "failed" });
  });

  it("clamps negative durations", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logJob({ job: "test", outcome: "completed", durationMs: -5 });
    expect(JSON.parse(String(spy.mock.calls[0]?.[0])).durationMs).toBe(0);
  });
});
