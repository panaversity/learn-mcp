// Focused, no-DB tests for strict `from`/`to` calendar-date validation in answer_business_question.
// Validation happens BEFORE any db.query; SQL structure and tenant scoping are unchanged.
import { describe, expect, it, vi } from "vitest";
import { answerBusinessQuestion, type QuestionInput, type Queryable } from "../src/sales/sales.js";

const ORG = "org-demo";
const base = { question: "monthly_revenue" as const, limit: 20 };

function noopDb(): Queryable {
  return { query: async () => ({ rows: [] }) };
}

function noCallDb(): { db: Queryable; query: ReturnType<typeof vi.fn> } {
  const query = vi.fn(async () => ({ rows: [] }));
  return { db: { query } as unknown as Queryable, query };
}

const INVALID_DATES = [
  "",
  " ",
  "abc",
  "2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00",
  "2026-01-01 00:00:00",
  "2026-01-01 ",
  " 2026-01-01",
  "2026/01/01",
  "01/01/2026",
  "01-01-2026",
  "20260101",
  "2026-1-1",
  "2026-01-1",
  "2026-1-01",
  "2026-01-1",
  "2026-00-01",
  "2026-13-01",
  "2026-01-00",
  "2026-01-32",
  "2026-02-29", // 2026 not a leap year
  "2023-02-29",
  "2026-02-30",
  "2026-04-31",
  "2026-00-10",
  "0000-00-00",
  "' OR '1'='1",
  "2026-01-01' OR '1'='1",
];

const VALID_DATES = [
  "2026-01-01",
  "2026-12-31",
  "2024-02-29", // leap year
  "2000-02-29",
  "2024-01-01",
  "0001-01-01",
  "9999-12-31",
];

describe("answer_business_question strict YYYY-MM-DD calendar-date validation", () => {
  it.each(INVALID_DATES)("rejects invalid `from` date %j before touching the DB", async (from) => {
    const { db, query } = noCallDb();
    await expect(answerBusinessQuestion(db, ORG, { ...base, from } as QuestionInput)).rejects.toThrow(/YYYY-MM-DD|valid calendar date/);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(INVALID_DATES)("rejects invalid `to` date %j before touching the DB", async (to) => {
    const { db, query } = noCallDb();
    await expect(answerBusinessQuestion(db, ORG, { ...base, to } as QuestionInput)).rejects.toThrow(/YYYY-MM-DD|valid calendar date/);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(VALID_DATES)("accepts valid `from` date %j and binds it as $2", async (from) => {
    const { db, query } = noCallDb();
    await answerBusinessQuestion(db, ORG, { ...base, from });
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][1]).toEqual([ORG, from, null, 20]);
  });

  it.each(VALID_DATES)("accepts valid `to` date %j and binds it as $3", async (to) => {
    const { db, query } = noCallDb();
    await answerBusinessQuestion(db, ORG, { ...base, to });
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][1]).toEqual([ORG, null, to, 20]);
  });

  it("accepts both valid from + to and binds $2/$3; SQL unchanged; org scoped to verified caller", async () => {
    const { db, query } = noCallDb();
    await answerBusinessQuestion(db, ORG, { ...base, from: "2026-01-01", to: "2026-12-31" });
    expect(query).toHaveBeenCalledOnce();
    const [sql, params] = query.mock.calls[0];
    expect(params).toEqual([ORG, "2026-01-01", "2026-12-31", 20]);
    expect(String(sql)).toContain("o.org_id=$1");
    expect(String(sql)).toContain("$2::date");
    expect(String(sql)).toContain("$3::date");
    expect(String(sql)).toContain("LIMIT $4");
    expect(String(sql)).not.toContain("ORG"); // org value never interpolated into SQL text
  });

  it("allows omitted from/to (null binding preserved)", async () => {
    const { db, query } = noCallDb();
    await answerBusinessQuestion(db, ORG, { ...base });
    expect(query.mock.calls[0][1]).toEqual([ORG, null, null, 20]);
  });

  it("does not require a DB for invalid-date rejection", async () => {
    await expect(answerBusinessQuestion(noopDb(), ORG, { ...base, from: "2026-02-30" })).rejects.toThrow();
  });
});
