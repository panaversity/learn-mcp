// Step 20: PLAN CHECK ON EVERY TOOL CALL. We monkey-patch `server.registerTool` once (after construction, before
// registering anything) so EVERY tool — sales, company, pgvector, durable-object, skills, billing — is wrapped.
// Order per call:
//   1. read per-company plan + per-plan monthly limit from Neon (fresh; never from tool input; tenant from token)
//   2. atomic reserve in the UsageMeter Durable Object named `org:<orgId>` (single-threaded; concurrency-safe)
//   3. costly-action confirmation (form + sealed requestState) BEFORE spending, when a costly tool's share is large
//   4. run handler; usage counted per company per UTC month.
// When a limit is reached: clear, RECOVERABLE message + upgrade link (dropped in `chatgpt` listing mode); call NOT executed.
// `get_my_plan` + `upgrade_plan` are usage-EXEMPT (always reachable to inspect/recover) but still authenticated.
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { acceptedContent, inputRequired } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/tenant.js";
import { tenantOrgObjectName } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import { readCompanyPlan } from "./company-billing.js";
import { usagePeriod, usageResetAtMs, type Plan } from "./plans.js";
import { isUsageExempt, isCostlyTool, usageUnits, COSTLY_USAGE_SHARE } from "./usage-units.js";
import type { UsageMeter } from "./usage-meter.js";
import { type ListingMode, dropsUpgradeLink } from "./listing.js";
import { upgradeLink } from "./upgrade-link.js";
import { type RequestStateCodecForBilling, verifyConfirmation, RequestStateError, sealedArgs } from "./request-state.js";

export interface BillingGate {
  tenant: TenantContext;
  router: TenantRouter;
  usageMeter: DurableObjectNamespace<UsageMeter>;
  listingMode: ListingMode;
  baseUrl: string;                 // for upgrade link
  requestStateCodec?: RequestStateCodecForBilling;
  nowMs?: () => number;
}

type AnyToolHandler = (args: unknown, ctx: ServerContext) => unknown;

export function withPlanCheck(server: McpServer, gate: BillingGate): void {
  const proto = server as unknown as { registerTool: (name: string, config: unknown, cb: AnyToolHandler) => unknown };
  const original = proto.registerTool.bind(server);
  proto.registerTool = (name: string, config: unknown, cb: AnyToolHandler) =>
    original(name, config, wrapHandler(name, cb, gate));
}

function wrapHandler(name: string, cb: AnyToolHandler, gate: BillingGate): AnyToolHandler {
  return async (args: unknown, ctx: ServerContext) => {
    if (isUsageExempt(name)) return cb(args, ctx); // billing tools remain reachable; still authenticated inside.

    const now = gate.nowMs ? gate.nowMs() : Date.now();
    const period = usagePeriod(now);
    const units = usageUnits(name, args);

    let plan: Plan; let billingStatus: string;
    try {
      const r = await readCompanyPlan(gate.router, gate.tenant);
      plan = r.plan; billingStatus = r.billing.billingStatus;
    } catch {
      return recoverable("BILLING_UNAVAILABLE", "Could not verify your company's plan right now; nothing was charged. Retry.", gate);
    }
    void billingStatus;

    const meter = gate.usageMeter.get(gate.usageMeter.idFromName(tenantOrgObjectName(gate.tenant.orgId)));
    const limit = plan.monthlyLimit;

    // 1. peek: would this call exceed? (cheap; the atomic reserve below re-checks under concurrency)
    try {
      const peek = await meter.peek(period, limit);
      if (limit !== null && peek.used + units > limit) return planLimitResult(gate, { plan, period, units, used: peek.used, limit, now });

      // 2. costly-action confirmation BEFORE spending (form + sealed requestState). Not consumed yet.
      if (isCostlyTool(name) && requestStateRequired(name, args, peek.used, units, limit)) {
        const confirmed = await isConfirmed(gate, name, args, ctx, { peekUsed: peek.used, units, limit, plan });
        if (!confirmed.ok) return confirmed.result;
      }

      // 3. ATOMIC reserve. single-threaded `org:<orgId>` object; concurrent calls can't both pass.
      const decision = await meter.consume(period, units, limit, now);
      if (!decision.allowed) return planLimitResult(gate, { plan, period, units, used: decision.used, limit: decision.limit, now });
    } catch {
      return recoverable("BILLING_UNAVAILABLE", "Could not verify usage right now; nothing was charged. Retry.", gate);
    }

    // 4. run.
    return cb(args, ctx);
  };
}

// ------------------------------------------------------------ limit message ----
interface LimitCtx { plan: Plan; period: string; units: number; used: number; limit: number | null; now: number; }

function planLimitResult(gate: BillingGate, c: LimitCtx): { content: Array<{ type: "text"; text: string }>; isError: true } {
  const resetAt = new Date(usageResetAtMs(c.now)).toISOString();
  const dropLink = dropsUpgradeLink(gate.listingMode);
  const link = dropLink ? null : upgradeLink(gate.baseUrl, nextTier(c.plan.plan), gate.tenant.orgId);
  const lines = [
    `PLAN_LIMIT_REACHED: your company is on plan "${c.plan.plan}" (${c.plan.name}) with a monthly limit of ${c.limit} usage unit(s); ` +
      `you have used ${c.used} in ${c.period}; this call needs ${c.units} and was NOT executed.`,
    `Recoverable: wait until usage resets at ${resetAt} (UTC)` + (dropLink ? "." : ` OR upgrade your plan.`),
  ];
  if (link) lines.push(`Upgrade (opens OUTSIDE the chat; no card details in chat): ${link}`);
  return { content: [{ type: "text", text: lines.join("\n") }], isError: true };
}

function nextTier(plan: string): string | undefined {
  if (plan === "free") return "pro";
  if (plan === "pro") return "team";
  return undefined;
}

function recoverable(code: string, message: string, gate: BillingGate): { content: Array<{ type: "text"; text: string }>; isError: true } {
  void gate;
  return { content: [{ type: "text", text: `${code}: ${message}` }], isError: true };
}

// ------------------------------------------------------------ costly action confirmation ----
const COSTLY_CONFIRM_KEY = "confirm_costly_action";
const ConfirmCostlySchema = z.object({ confirm: z.boolean() }).strict();

function shareOf(units: number, used: number, limit: number | null): number {
  if (limit === null) return 0;          // unlimited plan -> never "large share"
  if (limit <= 0) return 1;
  return (used + units) / limit;         // share of THIS month's limit this call would consume incl. itself
}

function requestStateRequired(tool: string, args: unknown, used: number, units: number, limit: number | null): boolean {
  void tool; void args;
  if (limit === null) return false;
  return shareOf(units, used, limit) >= COSTLY_USAGE_SHARE || used + units >= limit;
}

interface CostlyCtx { peekUsed: number; units: number; limit: number | null; plan: Plan; }

async function isConfirmed(
  gate: BillingGate, tool: string, args: unknown, ctx: ServerContext, c: CostlyCtx,
): Promise<{ ok: true } | { ok: false; result: unknown }> {
  const sharePct = Math.round(shareOf(c.units, c.peekUsed, c.limit) * 1000) / 10;
  const inputResponses = (ctx.mcpReq as { inputResponses?: Record<string, unknown> }).inputResponses;
  const hasResponses = !!inputResponses && Object.keys(inputResponses).length > 0;

  // sealed requestState must verify (org+user+tool+args+kind+expiry). Fail closed.
  if (gate.requestStateCodec) {
    const rawState = (ctx.mcpReq.requestState as <T = unknown>() => T | undefined)<string>();
    try {
      await verifyConfirmation(gate.requestStateCodec, {
        rawState, ctx,
        expect: { orgId: gate.tenant.orgId, userId: gate.tenant.userId, tool, args, kind: "costly_action_confirmation" },
      });
    } catch (e) {
      if (e instanceof RequestStateError) return { ok: false, result: costlyForm(gate, tool, args, ctx, c, sharePct) };
      throw e;
    }
  }

  // form-mode confirmation content (if the client returned anything, it must be an explicit accept=true).
  const resp = acceptedContent(inputResponses, COSTLY_CONFIRM_KEY, ConfirmCostlySchema);
  if (hasResponses && resp?.confirm !== true) return { ok: false, result: costlyForm(gate, tool, args, ctx, c, sharePct) };
  // plain two-call fallback (no elicitation): verified sealed token + retry == confirmation.
  return { ok: true };
}

async function costlyForm(
  gate: BillingGate, tool: string, args: unknown, ctx: ServerContext, c: CostlyCtx, sharePct: number,
): Promise<unknown> {
  const message =
    `Costly action confirmation required for "${tool}". This call would use ${c.units} usage unit(s); ` +
    `${sharePct}% of your ${c.limit} monthly limit for plan "${c.plan.plan}" ` +
    `(${c.peekUsed} used so far this month; ${Math.max(0, (c.limit ?? 0) - c.peekUsed - c.units)} would remain). ` +
    `Confirm to proceed. Nothing has been charged yet.`;
  let requestState: string | undefined;
  if (gate.requestStateCodec) {
    requestState = await gate.requestStateCodec.mint({
      kind: "costly_action_confirmation",
      orgId: gate.tenant.orgId, userId: gate.tenant.userId, tool, argsCanonical: sealedArgs(args),
      usageSharePct: sharePct, currentUsed: c.peekUsed, monthlyLimit: c.limit, plan: c.plan.plan,
    }, ctx);
  }
  return inputRequired({
    inputRequests: {
      [COSTLY_CONFIRM_KEY]: inputRequired.elicit({
        message,
        requestedSchema: ConfirmCostlySchema,
      }),
    },
    requestState,
  });
}
