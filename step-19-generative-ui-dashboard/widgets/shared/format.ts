import type { WidgetRow } from "./contract";

/** One number format for every widget, so the same value never looks different twice. */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

export function formatAmount(value: number, currency?: string | null): string {
  const formatted = formatNumber(value);
  return currency ? `${formatted} ${currency}` : formatted;
}

/** A fractional change as a signed percent: 0.12 becomes "+12%". */
export function formatPercent(fraction: number): string {
  const percent = fraction * 100;
  const sign = percent > 0 ? "+" : "";
  return `${sign}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(percent)}%`;
}

export function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

const LABEL_KEYS = ["month", "product", "customer", "name", "label", "category", "city"];

/** The row's display label: a known text field, else its first non-id text. */
export function labelOf(row: WidgetRow): string {
  for (const key of LABEL_KEYS) {
    const value = row[key];
    if (typeof value === "string" && value) return value;
  }
  const first = Object.entries(row).find(([key, value]) => typeof value === "string" && !/id$/i.test(key));
  return first ? String(first[1]) : "Row";
}

const VALUE_KEYS = ["revenue", "totalRevenue", "total", "amount", "units_sold", "unitsSold", "orders", "count", "value"];

/** The row's numeric measure: a known money/count field, else its first number. */
export function valueOf(row: WidgetRow): number {
  for (const key of VALUE_KEYS) {
    const value = row[key];
    if (typeof value === "number") return value;
  }
  const first = Object.values(row).find((value) => typeof value === "number");
  return typeof first === "number" ? first : 0;
}
