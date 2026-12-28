// Step 20: upgrade link. Opens OUTSIDE the chat (a real https URL), never a card form in chat. We point at a
// server-side flow: `<baseUrl>/billing/upgrade?plan=...` placeholder page that a human opens, OR a freshly
// created Stripe Checkout URL produced by the `upgrade_plan` tool. `chatgpt` listing mode drops the link.
export function upgradeLink(baseUrl: string, plan?: string, orgId?: string): string {
  const base = (baseUrl || "").replace(/\/$/, "");
  const u = new URL(`${base}/billing/upgrade`);
  if (plan) u.searchParams.set("plan", plan);
  // org is advisory for a human-opened page; the server re-derives org from the verified session there.
  if (orgId) u.searchParams.set("org", orgId);
  return u.toString();
}

/** Plain (non-elicitation) two-call fallback text containing a working link; no card details in chat. */
export function plainUpgradeFallback(link: string, planName?: string): string {
  return `Upgrade${planName ? ` to ${planName}` : ""} by opening this link OUTSIDE the chat (no card details are entered here): ${link}`;
}
