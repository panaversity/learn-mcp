import type { TenantContext } from "./context";

/**
 * Tenant-scoped names (book lesson 18.12). Anything the server stores or sends
 * outside Postgres (KV keys, Durable Object names, cache entries, queue
 * messages, Workflow runs, tasks, events) must carry the company too, or two
 * companies could share one entry. These helpers are the only way to build
 * such names: never write `org:${...}` by hand.
 *
 * Every name starts with `org:<orgId>:`, and the company always comes from the
 * tenant context (the verified token), never from tool input.
 */

// Ids and parts may not contain ":" (or anything else unusual), so a part can
// never smuggle in its own "org:<another company>:" prefix.
const SAFE = /^[A-Za-z0-9_.-]{1,128}$/;

function safe(kind: string, value: string): string {
  if (!SAFE.test(value)) throw new Error(`Unsafe ${kind} in a tenant-scoped name: ${JSON.stringify(value)}`);
  return value;
}

/**
 * A Workers KV key for this company, e.g. tenantKey(ctx, "settings") is
 * `org:<orgId>:settings`. Use it for every KV read and write from prompt 5 on.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  return ["org", safe("company id", ctx.orgId), ...parts.map((p) => safe("key part", p))].join(":");
}

/**
 * The name of a Durable Object (step 11 on). Per user by default
 * (`org:<orgId>:user:<userId>`, e.g. a draft order or a rate limit), or for the
 * whole company (`org:<orgId>:company`, e.g. a company-wide quota).
 * Pass the result to `idFromName()`: the same company and user always reach the
 * same object, and no other company can ever name it.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  const org = `org:${safe("company id", ctx.orgId)}`;
  return scope === "company" ? `${org}:company` : `${org}:user:${safe("user id", ctx.userId)}`;
}

/**
 * Carried by every queue message, Workflow run, task and event from step 12
 * on, so the handler knows which company and user the work is for, and can
 * re-check that the user is still a member (with the right role) before it
 * touches any data. requestId ties the background work to the request that
 * started it, in the logs.
 */
export type TenantEnvelope = {
  readonly orgId: string;
  readonly userId: string;
  readonly requestId: string;
};

/** The envelope for work started by this request. Built only from the tenant context. */
export function tenantEnvelope(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/**
 * Checks that something read back from a queue, a Workflow or a task is a
 * well-formed envelope before a handler trusts it. It only checks the shape:
 * the handler must still re-check membership and role in the database.
 */
export function isTenantEnvelope(value: unknown): value is TenantEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return [v.orgId, v.userId, v.requestId].every((x) => typeof x === "string" && SAFE.test(x));
}
