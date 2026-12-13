// Step 20: usage metering granularity. EVERY tool call counts 1 usage unit per company per month;
// heavy tools count extra weight (still per company, atomic in the UsageMeter Durable Object).
// `add_policy_document` splits one document into N passages + embeds each (real cost), so it counts N units
// (min 1). This makes "a large share of the plan" concrete for costly-action confirmation.
import { splitPassages } from "../sales/embed.js";

export const BASE_UNITS_PER_CALL = 1;

export function estimatePassageCount(content: string): number {
  return Math.max(1, splitPassages(content).length);
}

export function usageUnits(toolName: string, args: unknown): number {
  const base = BASE_UNITS_PER_CALL;
  if (toolName === "add_policy_document") {
    const content = (args as { content?: unknown } | null)?.content;
    if (typeof content === "string") return Math.max(base, estimatePassageCount(content));
  }
  return base;
}

/** Tools that don't count against the monthly limit and can't be blocked by exhaustion.
 *  Billing-management tools must stay reachable so a company can always inspect/recover its plan. */
export const USAGE_EXEMPT_TOOLS: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan"]);

/** Tools that, when their usage share is large, require a costly-action confirmation (form + sealed requestState). */
export const COSTLY_TOOLS: ReadonlySet<string> = new Set(["add_policy_document"]);

/** Confirm when this call would use at least this share of the monthly limit (or would exceed remaining). */
export const COSTLY_USAGE_SHARE = 0.05;

export function isUsageExempt(toolName: string): boolean {
  return USAGE_EXEMPT_TOOLS.has(toolName);
}

export function isCostlyTool(toolName: string): boolean {
  return COSTLY_TOOLS.has(toolName);
}
