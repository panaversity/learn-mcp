import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../../src/sales/cursor";
import { dateRangeProblem } from "../../src/sales/filters";
import { errorCode } from "../../src/security/redact";

// Step 17: unit tests for small pieces of core logic that had no test of their
// own. No database, no token, no network: each runs in milliseconds, so a
// broken helper is caught before any slower integration test runs.

describe("list_orders cursor", () => {
  const filters = { orgId: "orgA", userId: "userA", from: "2026-11-01", to: null };
  const position = { orderDate: "2026-11-14", orderNumber: "SO-01234" };

  it("round-trips a position for the same filters", async () => {
    const cursor = await encodeCursor(position, filters);
    expect(await decodeCursor(cursor, filters)).toEqual(position);
  });

  it("is opaque: base64url, with no company or user id in it", async () => {
    const cursor = await encodeCursor(position, filters);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    expect(decoded).not.toContain("orgA");
    expect(decoded).not.toContain("userA");
  });

  it("is refused for other filters, another user or another company", async () => {
    const cursor = await encodeCursor(position, filters);
    expect(await decodeCursor(cursor, { ...filters, from: "2026-10-01" })).toBeNull();
    expect(await decodeCursor(cursor, { ...filters, userId: "userB" })).toBeNull();
    expect(await decodeCursor(cursor, { ...filters, orgId: "orgB" })).toBeNull();
  });

  it("is refused when malformed or altered, without throwing", async () => {
    expect(await decodeCursor("not a cursor!", filters)).toBeNull();
    expect(await decodeCursor("", filters)).toBeNull();
    expect(await decodeCursor("x".repeat(500), filters)).toBeNull();
    const forged = btoa(JSON.stringify({ d: "2026-11-14", n: "DROP TABLE", f: "0" })).replace(/=+$/, "");
    expect(await decodeCursor(forged, filters)).toBeNull();
  });
});

describe("date range check", () => {
  it("accepts open, single-ended and same-day ranges", () => {
    expect(dateRangeProblem(undefined, undefined)).toBeNull();
    expect(dateRangeProblem("2026-11-01", undefined)).toBeNull();
    expect(dateRangeProblem(undefined, "2026-11-30")).toBeNull();
    expect(dateRangeProblem("2026-11-01", "2026-11-01")).toBeNull();
  });

  it("explains a backwards range in words the model can act on", () => {
    expect(dateRangeProblem("2026-12-01", "2026-11-01")).toMatch(/after.*Swap them/);
  });
});

describe("errorCode (what of an error may be logged)", () => {
  it("keeps a Postgres SQLSTATE and nothing else", () => {
    const pgError = Object.assign(new Error('Key (org_id, email)=(org1, ana@example.com) already exists'), { code: "23505" });
    expect(errorCode(pgError)).toBe("23505");
  });

  it("falls back to the class name, never the message", () => {
    expect(errorCode(new TypeError("postgres://owner:secret@host/db"))).toBe("TypeError");
    expect(errorCode({ code: "not-a-sqlstate" })).toBe("unknown");
    expect(errorCode(null)).toBe("unknown");
    expect(errorCode("a string")).toBe("unknown");
  });
});
