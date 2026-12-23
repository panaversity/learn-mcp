// Step 20: ChatGPT-listing setting. A listed ChatGPT plugin "may not show plans, promote upgrades, or link to
// checkout" (OpenAI plugin guidelines §5.1). The implemented setting `LISTING_MODE=chatgpt` (Wrangler var or
// secret; NOT per-tenant data) keeps ENFORCING per-company limits but DROPS all upgrade links + upgrade CTA
// + `upgrade_plan` tool. `get_my_plan` still reports current plan + usage (not promotion). Limits are unchanged.
// `default` (and any unknown value) = normal mode: limits + upgrade link. See DISTRIBUTION.md.

export const LISTING_MODES = ["default", "chatgpt"] as const;
export type ListingMode = (typeof LISTING_MODES)[number];
export const DEFAULT_LISTING_MODE: ListingMode = "default";

export function listingMode(env: { LISTING_MODE?: string } | string | undefined): ListingMode {
  const raw = typeof env === "string" ? env : env?.LISTING_MODE;
  return raw?.trim().toLowerCase() === "chatgpt" ? "chatgpt" : DEFAULT_LISTING_MODE;
}

/** In chatgpt-listing mode, never emit an upgrade link or checkout URL, and don't register upgrade_plan. */
export function dropsUpgradeLink(mode: ListingMode): boolean { return mode === "chatgpt"; }
