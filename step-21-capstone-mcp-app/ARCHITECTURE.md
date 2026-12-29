# Architecture: Stockroom Inventory's boundaries

When a coding agent writes most of the code, nobody reads every line (book lesson 15.10,
[Architecture is the control](https://agentfactory.panaversity.org/building-ai-workers/code-review/architecture-is-the-control/)).
So the boundaries below are the control: a few rules about the shape of the server, checked by
`scripts/check-architecture.sh` on every change. The rules describe what the code does today;
they were decided by the learner, not proposed and applied by an agent.

**Changing a rule.** Change `ARCHITECTURE.md` and the check in one commit, and the code it
governs in another. A rule changed in the same change as the code can be bent to fit it.

## Rule 1: one door to the database

**Only `src/postgres.ts` may import the `pg` client at runtime, open a transaction
(`BEGIN`/`COMMIT`/`ROLLBACK`) or set the tenant (`set_config('app.tenant_id')`).**
Everything else uses `forTenant` (tenant-scoped) or `withTransaction`, and may import the
`Client` *type* only.

Why: one module sets the tenant for each transaction, so pooled connections never leak one
company's state into another request, and row-level security is always in effect.

## Rule 2: names come from the tenant helpers

**Only `src/tenant.ts` may build KV keys or Durable Object names** (`tenantKey`,
`tenantObjectName`). No other file contains an `org:` literal.

Why: a cache key or object name built from anything but the verified token could hand one
company another company's data.

## Rule 3: secrets stay in their owners

**Only `src/auth.ts`, `src/auth-pages.ts` and `src/confirmations.ts` read
`BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` or `CONFIRMATION_SECRET` from `env`.** Tool,
consumer and workflow code never reads a secret; it receives what it needs as an argument.

Why: fewer readers means easier rotation, and no secret can drift into tool code or a log.

## Rule 4: folder boundaries

- `src/**` may import `src/` and packages; never `widgets/`, `test/` or `scripts/`.
- `widgets/**` may import `widgets/shared`, React and `@modelcontextprotocol/ext-apps`;
  never `src/` (widgets run in the host's iframe).
- `test/**` may import `src/` and `migrations/`.
- `scripts/**` may import `src/`, but any `src` module a script imports **directly** must not
  import `cloudflare:workers` (scripts run in Node, not the Workers runtime).

Why: each folder runs in a different place, with different globals available.

## What the check cannot catch

- A violation reached indirectly: a re-export, a dynamic `import()`, a name hidden in a
  variable, or a Worker-only module imported through another module (the Node-safe check
  looks only at the modules scripts import directly).
- Anything about SQL correctness, row-level security or runtime behaviour.
- Meaning: it checks what the code textually imports and reads, not what it does. Tenant
  IDs in tool input schemas, for example, are covered by the MCP tests
  (`test/tenancy/tenant-isolation.test.ts`), not by this check.

## Running it

From this folder:

```bash
bash scripts/check-architecture.sh
```

It prints every violation as `FAIL [rule] message`, with the file and line, and exits
non-zero. It also fails if a required folder is missing or a search itself fails, so a broken
check can never pass silently.
