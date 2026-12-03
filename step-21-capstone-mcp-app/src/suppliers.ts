import type { Client } from "pg";

export interface SupplierRow {
  supplierId: string;
  name: string;
  leadTimeDays: number;
}

export async function listSuppliers(client: Client, orgId: string): Promise<SupplierRow[]> {
  const result = await client.query<{ supplier_id: string; name: string; lead_time_days: number }>(
    "select supplier_id, name, lead_time_days from suppliers where org_id = $1 order by name",
    [orgId],
  );
  return result.rows.map((row) => ({ supplierId: row.supplier_id, name: row.name, leadTimeDays: row.lead_time_days }));
}

export class SupplierNotFoundError extends Error {}

export async function findSupplierIdByName(client: Client, orgId: string, name: string): Promise<string> {
  const result = await client.query<{ supplier_id: string }>(
    "select supplier_id from suppliers where org_id = $1 and name ilike $2 limit 1",
    [orgId, name],
  );
  const row = result.rows[0];
  if (!row) throw new SupplierNotFoundError(`No supplier named "${name}".`);
  return row.supplier_id;
}
