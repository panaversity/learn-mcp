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
 *
 * Animation is CSS-only and small on purpose: the iframe's content security
 * policy blocks script from other origins, and a screen that moves while a
 * person is reading numbers is worse than one that does not. Entrance motion is
 * transform-only, never opacity: if a host pauses or blocks animations, every
 * number and row must still be there. The KPI count-up is skipped when the host
 * asks for reduced motion.
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { count, money, useTheme } from "./_shared";

export type CardFormat = "money" | "count" | "text";
export type CardRow = Record<string, unknown>;

/** One number, formatted the way its card asked for. */
export function formatValue(value: unknown, format: CardFormat): string {
  if (format === "money") return money(value);
  if (format === "count") return count(value);
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

/** True when the host (or the person) asked for less motion. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

/**
 * A number that counts up to its value once, when the card appears.
 *
 * It is a small, honest flourish: the final frame is exactly the server's
 * number, the duration is short enough to read past, and with reduced motion the
 * number is simply there. `Intl` formatting runs every frame, so a currency
 * keeps its symbol and decimals the whole way.
 */
function AnimatedNumber({ value, format }: { value: number; format: CardFormat }) {
  const reduced = useReducedMotion();
  const [current, setCurrent] = useState(reduced ? value : 0);

  useEffect(() => {
    if (reduced || !Number.isFinite(value)) {
      setCurrent(value);
      return;
    }

    let frame = 0;
    const started = performance.now();
    const duration = 650;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      // easeOutCubic: quick start, gentle settle.
      const eased = 1 - Math.pow(1 - progress, 3);
      setCurrent(value * eased);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else setCurrent(value);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);

  return <>{formatValue(current, format)}</>;
}

/** Sun and moon: the theme toggle's two states, drawn inline (the iframe's CSP
 * blocks any icon font or CDN). */
function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z" />
    </svg>
  );
}

/**
 * The frame every screen shares: a heading, whose data it is, a theme toggle,
 * then the body. Chat hosts draw the card around the page, so this adds no
 * border of its own.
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
  const { theme, toggle } = useTheme();
  const next = theme === "dark" ? "light" : "dark";

  return (
    <div className="wrap">
      <div className="head">
        <div className="head-main">
          <h2>{title}</h2>
          {subtitle ? <span className="company">{subtitle}</span> : null}
        </div>
        <div className="head-right">
          <button
            type="button"
            className="theme-toggle"
            onClick={toggle}
            aria-label={`Switch to the ${next} theme`}
            title={`Switch to the ${next} theme`}
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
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
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : null;

  return (
    <div className="kpi">
      <span className="kpi-label">{title}</span>
      <span className="kpi-value">
        {numeric === null ? formatValue(value, format) : <AnimatedNumber value={numeric} format={format} />}
      </span>
      {note ? <span className="note">{note}</span> : null}
    </div>
  );
}

/**
 * A horizontal bar chart drawn with CSS.
 *
 * Bars are relative to the largest row, so a company with a thousand dollars of
 * sales and one with a million both read well. No chart library, no canvas and no
 * network: the iframe's CSP would block an external one anyway. Each bar grows
 * from the left once, on mount.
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
                <tr
                  key={index}
                  className="reveal-row"
                  style={{ animationDelay: `${Math.min(index, 12) * 35}ms` }}
                >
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
