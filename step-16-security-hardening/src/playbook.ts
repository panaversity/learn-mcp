import type { Client } from "pg";

// Tight on purpose: this text gets rendered straight into a skill the
// model reads on every matching request, so a company admin can't turn
// "our playbook" into "a 10,000-word essay" that bloats every call.
export const PLAYBOOK_FIELD_MAX_LENGTH = 1000;

export interface CompanyPlaybook {
  salesTargets: string;
  productTerms: string;
  signOffSteps: string;
}

const EMPTY_PLAYBOOK: CompanyPlaybook = { salesTargets: "", productTerms: "", signOffSteps: "" };

// Called inside forTenant - a company that's never configured a
// playbook gets back empty fields, not a missing-row error, so
// rendering the skill never has to special-case "no playbook yet".
export async function readCompanyPlaybook(client: Client, orgId: string): Promise<CompanyPlaybook> {
  const result = await client.query<{ sales_targets: string; product_terms: string; sign_off_steps: string }>(
    "select sales_targets, product_terms, sign_off_steps from company_playbooks where org_id = $1",
    [orgId],
  );
  const row = result.rows[0];
  return row
    ? { salesTargets: row.sales_targets, productTerms: row.product_terms, signOffSteps: row.sign_off_steps }
    : EMPTY_PLAYBOOK;
}

export interface CompanyPlaybookPatch {
  salesTargets?: string;
  productTerms?: string;
  signOffSteps?: string;
}

export async function writeCompanyPlaybook(
  client: Client,
  orgId: string,
  patch: CompanyPlaybookPatch,
): Promise<CompanyPlaybook> {
  const result = await client.query<{ sales_targets: string; product_terms: string; sign_off_steps: string }>(
    `insert into company_playbooks (org_id, sales_targets, product_terms, sign_off_steps, updated_at)
     values ($1, $2, $3, $4, now())
     on conflict (org_id) do update set
       sales_targets = coalesce($2, company_playbooks.sales_targets),
       product_terms = coalesce($3, company_playbooks.product_terms),
       sign_off_steps = coalesce($4, company_playbooks.sign_off_steps),
       updated_at = now()
     returning sales_targets, product_terms, sign_off_steps`,
    [
      orgId,
      patch.salesTargets ?? EMPTY_PLAYBOOK.salesTargets,
      patch.productTerms ?? EMPTY_PLAYBOOK.productTerms,
      patch.signOffSteps ?? EMPTY_PLAYBOOK.signOffSteps,
    ],
  );
  const row = result.rows[0];
  if (!row) throw new Error("company_playbooks upsert returned no row.");
  return { salesTargets: row.sales_targets, productTerms: row.product_terms, signOffSteps: row.sign_off_steps };
}
