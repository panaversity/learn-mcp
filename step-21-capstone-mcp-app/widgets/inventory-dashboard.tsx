/**
 * Dashboard: the one screen that is not designed in advance.
 *
 * The server sends a list of cards and this page draws them:
 *
 *   kpi     a number with a label
 *   chart   bars for a labelled number
 *   table   columns and rows
 *   report  a sentence or two, plus labelled facts
 *
 * That is the whole generative-UI contract. The model chooses a composition from
 * the tool's `intent` enum; the server decides the data, the wording and the
 * order; this page decides only how a card looks. Because the vocabulary is
 * closed, a new intent cannot ship arbitrary markup into the chat, and because
 * the parts are the same in every screen, the result still looks like one product.
 */
import { createRoot } from "react-dom/client";
import { ChartCard, KpiCard, ReportCard, Screen, TableCard } from "./_cards";
import type { CardFormat, CardRow } from "./_cards";
import { WidgetStatus, companyOf, useWidget } from "./_shared";

type Card =
  | { kind: "kpi"; id: string; title: string; value: number | string; format?: CardFormat; note?: string }
  | {
      kind: "chart";
      id: string;
      title: string;
      label_key: string;
      value_key: string;
      format?: CardFormat;
      rows: CardRow[];
      note?: string;
    }
  | {
      kind: "table";
      id: string;
      title: string;
      columns: { key: string; label: string; format?: CardFormat }[];
      rows: CardRow[];
      note?: string;
    }
  | {
      kind: "report";
      id: string;
      title: string;
      body: string;
      facts?: { label: string; value: string }[];
      tone?: "info" | "warning";
    };

function CardView({ card }: { card: Card }) {
  switch (card.kind) {
    case "kpi":
      return <KpiCard title={card.title} value={card.value} format={card.format} note={card.note} />;
    case "chart":
      return (
        <ChartCard
          title={card.title}
          labelKey={card.label_key}
          valueKey={card.value_key}
          format={card.format}
          rows={card.rows}
          note={card.note}
        />
      );
    case "table":
      return <TableCard title={card.title} columns={card.columns} rows={card.rows} note={card.note} />;
    case "report":
      return <ReportCard title={card.title} body={card.body} facts={card.facts} tone={card.tone} />;
  }
}

function Dashboard() {
  const state = useWidget("StockroomDashboard");
  const cards = (state.payload?.cards ?? []) as Card[];
  const company = companyOf(state.payload);
  const title = typeof state.payload?.title === "string" ? state.payload.title : "Stockroom dashboard";
  const subtitle = typeof state.payload?.subtitle === "string" ? state.payload.subtitle : company;

  // KPIs read as a row of big numbers, so consecutive ones share a grid; every
  // other card is full width.
  const groups: Card[][] = [];
  for (const card of cards) {
    const last = groups.at(-1);
    if (card.kind === "kpi" && last?.[0]?.kind === "kpi") last.push(card);
    else groups.push([card]);
  }

  return (
    <Screen title={title} subtitle={subtitle}>
      <WidgetStatus state={state}>
        <div className="cards">
          {groups.map((group) =>
            group[0]?.kind === "kpi" ? (
              <div className="kpis" key={`kpis-${group[0].id}`}>
                {group.map((card) => (
                  <CardView card={card} key={card.id} />
                ))}
              </div>
            ) : (
              <CardView card={group[0]!} key={group[0]!.id} />
            ),
          )}
        </div>
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<Dashboard />);
