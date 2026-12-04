/**
 * Plan: the screen `get_my_plan` returns.
 *
 * It draws the same three card kinds the dashboard uses (KPI, table, report) from
 * the same props, because a plan page is a composition, not a new design.
 *
 * There is deliberately no checkout button here. A card can open pages, and a
 * page could take card details, which is exactly what the book says not to do in
 * a chat surface. Payment stays on Stripe's own page, reached by a link the server
 * returns from `upgrade_plan`; this screen only says what the plan is and how
 * much of it is used.
 */
import { createRoot } from "react-dom/client";
import { KpiCard, ReportCard, Screen, TableCard } from "./_cards";
import type { CardFormat, CardRow } from "./_cards";
import { WidgetStatus, companyOf, useWidget } from "./_shared";

type Card =
  | { kind: "kpi"; id: string; title: string; value: number | string; format?: CardFormat; note?: string }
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
    case "table":
      return <TableCard title={card.title} columns={card.columns} rows={card.rows} note={card.note} />;
    case "report":
      return <ReportCard title={card.title} body={card.body} facts={card.facts} tone={card.tone} />;
  }
}

function Plan() {
  const state = useWidget("StockroomPlan");
  const cards = (state.payload?.cards ?? []) as Card[];
  const company = companyOf(state.payload);

  return (
    <Screen title="Plan and usage" subtitle={company}>
      <WidgetStatus state={state}>
        <div className="cards">
          {cards.map((card) => (
            <CardView card={card} key={card.id} />
          ))}
        </div>
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<Plan />);
