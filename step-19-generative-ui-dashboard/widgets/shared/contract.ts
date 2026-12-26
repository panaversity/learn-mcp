/**
 * The widget library's shared contract.
 *
 * Tools keep their own structuredContent, but every widget reads it into one of
 * these shapes and renders it with the same components. A new tool therefore
 * needs a reader in an existing widget, not a new widget.
 */

export type WidgetPeriod = {
  /** Short human label, for example "2025" or "2025-01-01 to 2025-03-31". */
  label: string;
  from?: string | null;
  to?: string | null;
};

export type WidgetMetric = {
  label: string;
  value: string | number;
  /** Context under the value, for example "12 order(s)". */
  hint?: string | null;
  /** Fractional change against the previous period: 0.12 means +12%. */
  delta?: number | null;
};

export type WidgetColumn = {
  key: string;
  label: string;
  align?: "left" | "right";
  /** Let long text wrap instead of forcing the table wide. */
  wrap?: boolean;
};

export type WidgetRow = Record<string, string | number | boolean | null>;

export type WidgetTarget = {
  label: string;
  current: number;
  target: number;
  /** current / target, as a fraction (1.2 means 120%). */
  percent: number;
};
