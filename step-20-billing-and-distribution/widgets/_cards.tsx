/**
 * Step 19: the widget library.
 *
 * Step 09 shipped one page per question. That works for three screens and stops
 * working for ten: each new screen meant another bundle, and the model had to
 * choose between pages instead of between views. Step 19 turns the pages into
 * parts.
 *
 * Every part takes the same few props — a `title`, a `note`, and its data — and
 * the same three formats (`money`, `count`, `text`), so a dashboard is a list of
 * cards rather than a new design each time. That consistency is what the model
 * reads in the tool's schema: "KPI card, chart, table, report" is a small,
 * predictable vocabulary it can compose with.
 *
 * Nothing here trusts its data. Text from the database is rendered as text
 * nodes, never as HTML (book lesson 20.7: what if the data holds page code?), so
 * a customer called `<img onerror=...>` is a strange-looking table cell, not
 * script running in the chat. Colours come from the host's CSS variables, so the
 * same card looks right in Claude and in ChatGPT.
 */
import type { ReactNode } from "react";
import { count, money } from "./_shared";

export type CardFormat = "money" | "count" | "text";
export type CardRow = Record<string, unknown>;

/** One number, formatted the way its card asked for. */
export function formatValue(value: unknown, format: CardFormat): string {
  if (format === "money") return money(value);
  if (format === "count") return count(value);
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

/**
 * The frame every screen shares: a heading, whose data it is, then the body.
 * Chat hosts draw the card around the page, so this adds no border of its own.
 */
export function Screen({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <div className="wrap">
      <div className="head">
        <h2>{title}</h2>
        {subtitle ? <span className="company">{subtitle}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** A big number with a label. The first thing a manager reads. */
export function KpiCard({
  title,
  value,
  format = "count",
  note,
}: {
  title: string;
  value: unknown;
  format?: CardFormat;
  note?: string;
}) {
  return (
    <div className="kpi">
      <span className="kpi-label">{title}</span>
      <span className="kpi-value">{formatValue(value, format)}</span>
      {note ? <span className="note">{note}</span> : null}
    </div>
  );
}

/**
 * A horizontal bar chart drawn with CSS.
 *
 * Bars are relative to the largest row, so a company with a thousand dollars of
 * sales and one with a million both read well. No chart library, no canvas and no
 * network: the iframe's CSP would block an external one anyway.
 */
export function ChartCard({
  title,
  labelKey,
  valueKey,
  format = "money",
  rows,
  note,
}: {
  title: string;
  labelKey: string;
  valueKey: string;
  format?: CardFormat;
  rows: CardRow[];
  note?: string;
}) {
  const values = rows.map((row) => Number(row[valueKey]) || 0);
  const largest = values.reduce((max, value) => Math.max(max, value), 0);

  return (
    <section className="card">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="note">No rows for this company in this period.</p>
      ) : (
        <div className="bars" role="img" aria-label={title}>
          {rows.map((row, index) => {
            const value = values[index] ?? 0;
            const share = largest > 0 ? (value / largest) * 100 : 0;
            const label = String(row[labelKey] ?? "—");
            return (
              <div className="bar" key={`${label}-${index}`}>
                <span className="label" title={label}>
                  {label}
                </span>
                <span className="track">
                  <span className="fill" style={{ width: `${share}%` }} />
                </span>
                <span className="value">{formatValue(value, format)}</span>
              </div>
            );
          })}
        </div>
      )}
      {note ? <p className="note">{note}</p> : null}
    </section>
  );
}

/** A real table: sticky header, aligned numbers, its own scroll container. */
export function TableCard({
  title,
  columns,
  rows,
  note,
}: {
  title: string;
  columns: { key: string; label: string; format?: CardFormat }[];
  rows: CardRow[];
  note?: string;
}) {
  return (
    <section className="card">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="note">No rows for this company.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column.key} className={column.format && column.format !== "text" ? "num" : undefined}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={column.format && column.format !== "text" ? "num" : undefined}
                    >
                      {formatValue(row[column.key], column.format ?? "text")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {note ? <p className="note">{note}</p> : null}
    </section>
  );
}

/** A short written reading of the screen: what the numbers mean. */
export function ReportCard({
  title,
  body,
  facts,
  tone = "info",
}: {
  title: string;
  body: string;
  facts?: { label: string; value: string }[];
  tone?: "info" | "warning";
}) {
  return (
    <section className={tone === "warning" ? "card report warning" : "card report"}>
      <h3>{title}</h3>
      <p className="body">{body}</p>
      {facts && facts.length > 0 ? (
        <dl className="facts">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

/**
 * A framed form. The only interactive part of the library, and the only one that
 * writes: the widget that uses it calls a tool back through the host, so the
 * write still runs with the person's token and company.
 */
export function FormCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h3>{title}</h3>
      {children}
    </section>
  );
}
