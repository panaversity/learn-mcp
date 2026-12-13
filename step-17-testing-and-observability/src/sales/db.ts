// Step 17: compatibility shim. The tenant data-access layer MOVED to src/tenant/db.ts.
// The `pg` driver is imported ONLY in src/tenant/db.ts; transactions are opened ONLY in forTenant there.
// Tools import `forTenant` from the tenant module; this re-export keeps existing imports (and tests) working.
// New code should import from "../tenant/db.js" (or "./tenant/db.js"). See ARCHITECTURE.md.
export * from "../tenant/db.js";
