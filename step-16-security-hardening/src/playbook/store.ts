import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";

/**
 * Step 10: the company's sales playbook (migration 0011), the data behind its
 * company-playbook skill. Read and written only inside the company's own
 * transaction (forTenant), so row-level security keeps every company to its
 * own row, and the company always comes from the token, never from input.
 *
 * No KV cache, unlike company_settings: the playbook is read only when a
 * client lists or loads skills, and it must be exact, because its digest is
 * what the client's approval is bound to.
 */

// One line of plain text: no line breaks or other control characters, so a
// value can't start a new Markdown heading or list when it is rendered into
// the skill (it always stays inside its quote block).
const plainLine = (field: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `${field} needs at least ${min} characters.`)
    .max(max, `${field} can be at most ${max} characters.`)
    // A plain \x range rather than \p{Cc} with the u flag: this pattern is
    // published in the tool's JSON Schema, and not every client's validator
    // (ChatGPT's) understands Unicode property escapes. Same characters: the
    // C0 controls, DEL and the C1 controls.
    .regex(/^[^\x00-\x1F\x7F-\x9F]*$/, `${field} must be one line of plain text (no line breaks).`);

export const playbookInput = z
  .object({
    monthly_revenue_target: z
      .number()
      .min(0, "monthly_revenue_target can't be negative.")
      .max(1_000_000_000, "monthly_revenue_target can be at most 1,000,000,000.")
      .nullable()
      .optional()
      .describe("The revenue the company aims for each month, in its reporting currency. null clears it."),
    product_terms: plainLine("product_terms", 0, 600)
      .optional()
      .describe("Payment, delivery and minimum-order terms, as one line of plain text (up to 600 characters). An empty string clears them."),
    signoff_steps: z
      .array(plainLine("Each sign-off step", 3, 200))
      .max(5, "signoff_steps can have at most 5 steps.")
      .optional()
      .describe("Who signs off a large order, in order, up to 5 steps (e.g. 'Sales lead approves the discount'). Replaces the whole list; [] clears it."),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), "Give at least one field to change.");
export type PlaybookChange = z.infer<typeof playbookInput>;

export const playbookSchema = z.object({
  monthly_revenue_target: z.number().nullable(),
  product_terms: z.string(),
  signoff_steps: z.array(z.string()),
  /** 0 until the first save, then up by one on every save. */
  version: z.number(),
  updated_at: z.string().nullable(),
});
export type Playbook = z.infer<typeof playbookSchema>;

const EMPTY: Playbook = { monthly_revenue_target: null, product_terms: "", signoff_steps: [], version: 0, updated_at: null };

type Row = { monthly_revenue_target: string | null; product_terms: string; signoff_steps: string[]; version: number; updated_at: Date };
const COLUMNS = "monthly_revenue_target, product_terms, signoff_steps, version, updated_at";

function fromRow(row: Row | undefined): Playbook {
  if (!row) return EMPTY;
  return {
    // numeric arrives as a string
    monthly_revenue_target: row.monthly_revenue_target === null ? null : Number(row.monthly_revenue_target),
    product_terms: row.product_terms,
    signoff_steps: row.signoff_steps,
    version: row.version,
    updated_at: row.updated_at.toISOString(),
  };
}

/** The company's playbook, or an empty one (version 0) if no admin has saved one yet. */
export async function getPlaybook(databaseUrl: string, tenant: TenantContext): Promise<Playbook> {
  const row = await forTenant(
    { tenant, databaseUrl },
    async (db) => (await db.query<Row>(`select ${COLUMNS} from company_playbooks where org_id = $1`, [tenant.orgId])).rows[0],
    { readOnly: true },
  );
  return fromRow(row);
}

/** Saves a change (creating the row the first time) and bumps the version. Returns the saved playbook. */
export async function updatePlaybook(databaseUrl: string, tenant: TenantContext, change: PlaybookChange): Promise<Playbook> {
  const row = await forTenant({ tenant, databaseUrl }, async (db) => {
    // The first save creates the row at version 1; every later save adds one.
    const created = await db.query("insert into company_playbooks (org_id) values ($1) on conflict (org_id) do nothing", [tenant.orgId]);
    const isFirstSave = created.rowCount === 1;
    const { rows } = await db.query<Row>(
      `update company_playbooks
          set monthly_revenue_target = case when $2 then $3::numeric else monthly_revenue_target end,
              product_terms          = coalesce($4, product_terms),
              signoff_steps          = coalesce($5::text[], signoff_steps),
              version                = case when $7 then version else version + 1 end,
              updated_at             = now(),
              updated_by             = $6
        where org_id = $1
        returning ${COLUMNS}`,
      [
        tenant.orgId,
        // null is a real value for the target (it clears it), so say separately whether it was given.
        change.monthly_revenue_target !== undefined,
        change.monthly_revenue_target ?? null,
        change.product_terms ?? null,
        change.signoff_steps ?? null,
        tenant.userId,
        isFirstSave,
      ],
    );
    return rows[0];
  });
  return fromRow(row);
}
