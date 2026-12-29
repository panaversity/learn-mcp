import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forTenant } from "./postgres";
import { currentMemberRole } from "./tenant";
import { recordServiceAudit } from "./audit";

export const valuationParamsSchema = z.object({ tenant: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }), runId: z.string().min(1), periodStart: z.string().date(), periodEnd: z.string().date() }).strict();
export type ValuationParams = z.infer<typeof valuationParamsSchema>;

export class ValuationWorkflow extends WorkflowEntrypoint<Env, ValuationParams> {
  async run(event: WorkflowEvent<ValuationParams>, step: WorkflowStep) {
    const parsed = valuationParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("Invalid valuation report parameters.");
    const { tenant, runId, periodStart, periodEnd } = parsed.data;
    const env = this.env as unknown as { AUTH_DB?: D1Database; HYPERDRIVE?: { connectionString: string } };
    if (!env.AUTH_DB || !env.HYPERDRIVE) throw new NonRetryableError("Valuation Workflow is missing database bindings.");
    const role = await step.do("check-requester-role", () => currentMemberRole(env.AUTH_DB!, tenant.orgId, tenant.userId));
    if (!role || (role !== "manager" && role !== "owner")) {
      const reason = "A manager or owner role is required for valuation reports.";
      await step.do("record-refusal", async () => forTenant({ orgId: tenant.orgId }, env.HYPERDRIVE!.connectionString, async (db) => {
        await db.query("UPDATE public.valuation_reports SET status='refused',refusal_reason=$3,updated_at=now() WHERE org_id=$1 AND run_id=$2", [tenant.orgId,runId,reason]);
      }));
      return { runId, status: "refused", reason };
    }
    const summary = await step.do("calculate-stock-valuation", async () => forTenant({ orgId: tenant.orgId }, env.HYPERDRIVE!.connectionString, async (db) => {
      const result = await db.query(`WITH later AS (
        SELECT product_id, sum(delta) AS delta FROM public.stock_movements
        WHERE org_id=$1 AND occurred_at >= ($2::date + interval '1 day') GROUP BY product_id
      ), current_stock AS (
        SELECT product_id, sum(on_hand) AS quantity FROM public.stock_levels WHERE org_id=$1 GROUP BY product_id
      ) SELECT count(*)::int AS products,
        COALESCE(sum((COALESCE(s.quantity,0)-COALESCE(l.delta,0))*p.unit_cost),0)::numeric(14,2)::text AS stock_value
      FROM public.products p LEFT JOIN current_stock s ON s.product_id=p.product_id
      LEFT JOIN later l ON l.product_id=p.product_id WHERE p.org_id=$1`, [tenant.orgId,periodEnd]);
      return { products: Number(result.rows[0]?.products ?? 0), stockValue: String(result.rows[0]?.stock_value ?? "0.00"), valuationBasis: "Period end quantity at current unit cost" };
    }));
    await step.do("publish-valuation-report", async () => forTenant({ orgId: tenant.orgId }, env.HYPERDRIVE!.connectionString, async (db) => {
      await db.query("UPDATE public.valuation_reports SET status='published',summary=$3::jsonb,products_read=$4,total_products=$4,published_at=now(),updated_at=now() WHERE org_id=$1 AND run_id=$2", [tenant.orgId,runId,JSON.stringify({ ...summary, periodStart, periodEnd }),summary.products]);
      await recordServiceAudit({ connectionString: env.HYPERDRIVE!.connectionString, orgId: tenant.orgId, userId: tenant.userId, tool: "service:valuation-workflow", outcome: "ok", action: "valuation_published", targetType: "valuation_report", targetId: runId, detail: summary });
    }));
    return { runId, status: "published", ...summary };
  }
}
