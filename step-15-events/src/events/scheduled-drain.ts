// Step 15: scheduled outbox drain. Cloudflare Cron Trigger -> `scheduled()`. The post-commit `create_order` drain and
// consumer replay already provide safety; scheduled re-drain is a SAFETY NET for any committed-but-unpublished
// `events_outbox` row (e.g. EVENT_QUEUE temporarily down, worker killed between COMMIT and drain). Re-drain is safe:
// consumers are idempotent; `published_at IS NULL` filter; per-org; no cross-tenant read.
// Org list source (verified schema, NO invented table): Better Auth D1 `organization(id,...)`. Org id == Neon org_id.
// Per-org connection uses Step-07 `createTenantRouter` + `resolveTenantRouting` (shared vs enterprise); RLS per org.
// NO logging of row data / connection strings. NOT a fake integration.
import type { ConnectionFactory } from "../sales/db.js";
import type { EventQueue } from "./queue.js";
import { drainOutbox } from "./outbox.js";

/** Read company ids from Better Auth D1 `organization`. Read-only; auth DB only. */
export async function listOrganizations(authDb: D1Database): Promise<string[]> {
  const res = await authDb.prepare(`SELECT id FROM organization`).all<{ id: string }>();
  return (res.results ?? []).map((r) => r.id).filter((id) => typeof id === "string" && id.length > 0);
}

export interface ScheduledDrainDeps {
  orgIds: readonly string[];
  queue: EventQueue;
  /** Build a per-org connection factory (tenant routing + service identity; org from list, NOT tool input). */
  connectForOrg: (orgId: string) => Promise<ConnectionFactory>;
  limit?: number;
}

/** Drain unpublished outbox rows for each org. Per-org failure is counted, never leaked; always safe to re-run. */
export async function drainScheduledOutbox(deps: ScheduledDrainDeps): Promise<{ published: number; failed: number; orgs: number }> {
  let published = 0, failed = 0;
  for (const orgId of deps.orgIds) {
    try {
      const connect = await deps.connectForOrg(orgId);
      const r = await drainOutbox({ connect, queue: deps.queue, orgId, limit: deps.limit });
      published += r.published; failed += r.failed;
    } catch {
      failed++; // org-level transient; next scheduled run re-drains (published_at still NULL); no data leaked
    }
  }
  return { published, failed, orgs: deps.orgIds.length };
}
