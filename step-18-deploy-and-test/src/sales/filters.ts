import { z } from "zod";

/**
 * Date filters shared by list_orders and get_sales_summary. Calendar dates
 * only (YYYY-MM-DD), both ends inclusive, so "November 2026" is
 * from 2026-11-01 to 2026-11-30.
 */
export const dateRange = {
  from: z.iso.date("from must be a date like 2026-11-01.").optional().describe("Only orders on or after this date (YYYY-MM-DD). Leave out for no lower limit."),
  to: z.iso.date("to must be a date like 2026-11-30.").optional().describe("Only orders on or before this date (YYYY-MM-DD), inclusive. Leave out for no upper limit."),
};

/** A recoverable message when the range is backwards, or null when it is fine. */
export function dateRangeProblem(from: string | undefined, to: string | undefined): string | null {
  // ISO dates compare correctly as strings.
  return from && to && from > to ? `from (${from}) is after to (${to}). Swap them, or widen the range.` : null;
}
