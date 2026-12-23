# ARCHITECTURE.md: the boundaries of learn-mcp-step-17

Step 17 (book lesson 15.10, "Architecture is the control"). From here on coding agents write most of the changes to this server, and nobody reads every line. So the shape of the server is governed by a few boundaries, written here, and enforced by `scripts/check-architecture.sh`, which CI runs on every push and which fails any change that crosses one.

**Who owns this page.** The rules are the owner's decisions. An agent may propose a change to a rule, but **a rule and the code it governs never change in the same commit**: change the rule (this page and the script) in one reviewed commit, then the code in another. That way a change can't quietly loosen the rule it would otherwise break.

## The layers

```
src/index.ts         the Worker: sign-in pages, /mcp, queue(), scheduled(), the DO and Workflow classes
src/server.ts        one McpServer per request: registers every tool, resource and skill
src/tools/           one file per tool (the model's interface); widgets, skills, tasks, events beside them
src/{sales,reports,imports,events,retrieval,playbook,settings,state}/   the business logic each tool calls
src/{db,tenant,security,observability,auth}/   the foundations: database, tenant context, confirmations and audit, spans, sign-in
```

Calls go down this list, never up.

## The rules

Each rule was proposed from what the code did on 2026-12-04, and the check passed on that code before the rule was adopted.

| # | Rule | Why | Allowed in | Checked by |
| --- | --- | --- | --- | --- |
| 1 | **Only `src/db/` opens a database connection or transaction, and only `src/db/tenant.ts` (`forTenant`) sets the tenant** (`set_config('app.tenant_id', …, true)`). Everything else gets a client from `forTenant`. | Row-level security only works if every transaction sets the company first, and only from the verified token. One place doing it means one place to get right (book lesson 19.10). | `withDb`, `inTransaction`, `BEGIN`/`COMMIT`/`ROLLBACK`: `src/db/`. `set_config`: `src/db/tenant.ts` | the check |
| 2 | **Only `src/db/client.ts` imports the database driver (`pg`) as code**, and nothing outside `src/db/` imports `src/db/client.ts`. Other modules may import the driver's **types** (`import type { Client } from "pg"`), which can't open a connection. | A tool that imports the driver can connect without `forTenant`, so without the company set: a cross-tenant leak waiting to happen. | `src/db/client.ts` (and `src/db/` for `db/client`) | the check |
| 3 | **Durable Object names and KV keys are built only by the tenant helpers** in `src/tenant/names.ts` (`tenantObjectName`, `tenantKey`), from the verified company and user, never from tool input. Workers KV is read and written only in `src/settings/store.ts`. No Durable Object id is random or parsed from a string. | One company must never reach another's draft, rate limit, subscriptions or cached settings. A name built anywhere else could skip the company prefix. | `getByName`/`idFromName` only with `tenantObjectName(…)`; `"org:…"` only in `src/tenant/names.ts`; KV calls only in `src/settings/store.ts` (Durable Object storage, `ctx.storage.kv`, is per object and allowed) | the check |
| 4 | **Each secret is read from `env` in exactly one place:** `BETTER_AUTH_SECRET` in `src/auth/auth.ts`, `CONFIRM_STATE_KEY` in `src/server.ts` (which hands it to `Confirmations`). No other secret is read from `env` anywhere in `src/`. | Few places that touch a secret means few places that could log it, return it or send it on (SECURITY.md R10). | as listed | the check |
| 5 | **The foundations never import the layers above them:** `src/db/`, `src/tenant/`, `src/security/` and `src/observability/` never import from `src/tools/`, `src/server.ts` or `src/index.ts`. And (rule 2) tools never import `src/db/client.ts`. | Keeps the foundations small and testable on their own, and stops a tool's convenience helper from becoming something the tenant or database layer depends on. | | the check |
| 6 | **No tool, resource or prompt takes a company or user id as input.** The company and user come only from the verified token (AGENTS.md, Multi-tenancy). | A model, or text injected into it, could otherwise ask for another company's data by id. | nowhere | `test/contract/tools.test.ts` (it reads the real input schemas from `tools/list`; a text search can't do this reliably) |

## What the check cannot catch

The top of `scripts/check-architecture.sh` lists it: code that hides what it does (a computed import, a re-export that passes the driver through another file, SQL built from pieces, `env` read through a variable), whether a rule itself is right, and behaviour (a correct `forTenant` call that still queries the wrong rows is caught by the cross-tenant tests). Comment lines are skipped, so prose may name the forbidden things.

## When the check fails

It prints the rule, the file and the line. Either fix the code (almost always), or, if the rule is wrong, change this page and the script first, in their own commit, with the reason, and then the code. Never both in one commit.
