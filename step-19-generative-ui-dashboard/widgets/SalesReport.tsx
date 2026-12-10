// Sales report widget: narrative rows from answer_business_question (or any structured summary).
// Values are rendered as React text, never as raw HTML, so imported/customer text cannot run.
import { mountWidget } from "./shared.js";

function SalesReport({ data }: { data: any }) {
  const rows = Array.isArray(data.rows) ? data.rows.slice(0, 20) : [];
  return (
    <article className="report">
      <h2>{data.about ?? data.question ?? "Sales report"}</h2>
      <p>Company scoped analysis</p>
      <div className="report-rows">
        {rows.length > 0
          ? rows.map((row: any, index: number) => <pre key={index}>{JSON.stringify(row, null, 2)}</pre>)
          : <p>No matching data for this period.</p>}
      </div>
    </article>
  );
}

await mountWidget("sales-report", SalesReport);
