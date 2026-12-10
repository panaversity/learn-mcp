// Step 20 `my-plan` widget. Small read-only display of plan + usage. NO checkout inside; no card fields;
// no upgrade button; upgrade link (if present, opens OUTSIDE the chat) is rendered as plain text/link only.
// Server enforces limits; this widget trusts only server-provided data. Only own-company data.
import { createApp, esc } from "./shared.js";

interface MyPlan {
  plan?: string; name?: string; monthly_limit?: number | null; usage_this_month?: number;
  remaining_this_month?: number | null; period?: string; resets_at?: string; billing_status?: string;
  usage_share?: number; upgrade_url?: string | null; listing_mode?: string; checkout_in_widget?: boolean;
}

const app = createApp("my-plan");
const root = document.getElementById("root")!;
app.ontoolresult = ({ content, structuredContent }: any) => { render(extract(content, structuredContent)); };
await app.connect();

function extract(content: any, structuredContent: any): MyPlan {
  if (structuredContent && typeof structuredContent === "object") return structuredContent as MyPlan;
  try { return JSON.parse(content?.[0]?.text ?? "{}"); } catch { return {}; }
}

function render(d: MyPlan) {
  const limit = d.monthly_limit === null || d.monthly_limit === undefined ? "unlimited" : esc(d.monthly_limit);
  const used = esc(d.usage_this_month ?? 0);
  const remaining = d.remaining_this_month === null || d.remaining_this_month === undefined ? "—" : esc(d.remaining_this_month);
  const sharePct = Math.round((d.usage_share ?? 0) * 100);
  const listing = d.listing_mode === "chatgpt";
  // Never render any checkout form. Upgrade link only when server provided it AND not chatgpt listing mode.
  const upgrade = !listing && d.upgrade_url
    ? `<p class="muted">Upgrade opens outside chat: <a href="${esc(d.upgrade_url)}" target="_blank" rel="noopener noreferrer">${esc(d.upgrade_url)}</a></p>`
    : "";
  root.innerHTML = `
    <section aria-label="My plan and usage">
      <h2>Plan: ${esc(d.plan ?? "?")} <small>(${esc(d.name ?? "")})</small></h2>
      <ul>
        <li>Status: ${esc(d.billing_status ?? "active")}</li>
        <li>Monthly limit: ${limit} usage unit(s)</li>
        <li>Used this month: ${used} (${sharePct}%)</li>
        <li>Remaining this month: ${remaining}</li>
        <li>Period: ${esc(d.period ?? "")}; resets ${esc(d.resets_at ?? "")}</li>
      </ul>
      ${upgrade}
      <p class="muted">No checkout in this widget. Limits are enforced on the server.</p>
    </section>`;
}
