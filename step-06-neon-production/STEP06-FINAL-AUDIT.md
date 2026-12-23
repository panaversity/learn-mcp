# Step 06 — Final Audit and Verification

Audit date: 2026-12-05. Scope: `step-06-neon-production` only.

## Overall verdict

**NOT READY — FIXES REQUIRED**

The implementation has good code-level tenant controls, and prior local evidence records a successful PostgreSQL test run. In this run, the database-dependent tests could not be repeated, the Cloudflare Workers tests failed to start in this environment, and live Neon/Hyperdrive state could not be checked. A least-privilege concern also remains: migration `0006` grants the connector role default DML rights on all future tables in `public`. Resolve that with an owner-role migration and verify role memberships and production state before deployment review.

## Files inspected

- Repository instructions: `AGENTS.md`.
- Step instructions/configuration: `README.md`, `PLAN.md`, `NOTES.md`, `package.json`, `wrangler.jsonc`, `tsconfig.json`, `vitest.config.ts`, `vitest.node.config.ts`.
- Application source: `src/index.ts`; `src/auth/auth.ts`, `options.ts`, `caller.ts`, `client-allowlist.ts`; `src/tenant/tenant.ts`; `src/tools/list-company-members.ts`; `src/sales/db.ts`, `sales.ts`, `query-check.ts`.
- Database: `db/migrate.mjs` and migrations `0001` through `0006`.
- Tests and harness: all files under `test/`, including the Postgres setup harness and Node/Workers test configurations.
- Existing artifacts: files under `evidence/`, including the RLS policy/role output, prior test and typecheck logs, migration log, and local smoke transcript.

## Files changed and why

- Created this report to record the audit and actual check outcomes.
- No application source or migration was changed. The existing Step-06 files already had uncommitted user changes; they were preserved. `wrangler types` refreshed the generated Worker type definitions as part of typecheck (that file was already modified before this audit).

## Authentication audit

- **PASS — code review:** `requireMcpAuth` is configured for the `/mcp` resource. The installed Better Auth MCP handler verifies JWT signature, issuer, audience, expiry, and required `azp` claim before passing claims to the callback. Missing/invalid bearer tokens are rejected by this wrapper.
- **PASS — code review:** Better Auth creates `org_id` from the selected organization reference ID via `customAccessTokenClaims`; the organization selection checks the user’s D1 memberships.
- **PASS — code review:** `resolveCaller` requires `sub` and `org_id`, then re-queries `member` in D1 by both user and organization on every request. It derives the role from current D1 state, not token role claims. `list_company_members` checks the current member and admin role again before reading the organization’s member list.
- **PASS — code review:** verified caller information is placed in `authInfo.extra`, recovered by `callerFrom`, and passed into registered sales tools. Sales tool inputs do not accept tenant or user identifiers.
- **BLOCKED — runtime auth tests:** the Workers test suite did not initialize, so a real Better Auth token/JWKS request flow was not exercised during this run. The prior smoke artifact records `/mcp` returning 401 without a bearer token, but that is not a successful authenticated flow.

## Tenant-isolation audit

- **PASS — code review:** all six registered sales tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`) invoke `forTenant` around their database work.
- **PASS — code review:** `forTenant` requires a non-empty org ID, begins a transaction, parameter-binds that verified ID to `set_config('app.tenant_id', $1, true)`, runs the callback in that transaction, commits or rolls back, and closes factory-created clients.
- **PASS — code review:** business SQL uses fixed query text and parameters, and queries include tenant predicates. `query-check.ts` and the query-capture test are intended to detect business queries lacking `org_id`.
- **PASS — code review:** `order_items_1nf` is created by migration `0002` but is not referenced by application source. `schema_migrations` is used only by migration/test setup, not application source; migration `0006` revokes connector access to it.
- **BLOCKED — live tenant isolation:** safe cross-tenant tests against the actual application connection were not possible without a reachable database. Prior local test artifacts are not proof of current production behavior.

## Database and RLS audit

- **PASS — prior captured evidence only:** `evidence/rls-policies.log` records RLS enabled and forced for `public.categories`, `customers`, `products`, `orders`, `order_items`, and `staging.flat_sales`. It records `FOR ALL` policies on each table with `USING` and `WITH CHECK` both comparing `org_id` to `current_setting('app.tenant_id', true)`.
- **PASS — source review:** migration `0006` creates the same six policies and forces RLS; absent tenant context fails closed. `staging.flat_sales` receives SELECT-only connector table access, still guarded by RLS.
- **PASS — source review:** no `SECURITY DEFINER` functions, application-accessible views, or materialized views are created by the inspected migrations. The connector’s described access paths are fixed SQL against listed sales tables and catalog introspection; D1 access is separately parameterized.
- **FAIL — least-privilege default grants:** migration `0006` runs `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector`. This gives the connector access to every future public table created under the applicable role, including a table that may later be added without RLS. Current explicit grants are narrower, but this default grant undermines that boundary over time. Remove/revoke the default privilege with a follow-up migration executed by the role that owns it, and verify it in the target database. No migration was applied during this audit.
- **BLOCKED — current database state:** no database connection or `.dev.vars` was available. Therefore current policy state, the actual Hyperdrive application role, role memberships, effective privileges, owner privileges, and real cross-tenant behavior were not queried. The saved evidence is a prior local capture without enough context to establish current production state.

## Database role and privilege audit

- **PASS — migration source:** `stockroom_connector` is created as `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`; explicit grants cover the five normalized public business tables and read-only staging data. Schema creation and `TRUNCATE` are revoked, and the connector is not intentionally granted ownership or grant options.
- **PASS — prior captured evidence only:** `evidence/rls-policies.log` shows `stockroom_connector rolsuper=false, rolbypassrls=false`, `stockroom_owner rolsuper=false, rolbypassrls=false`, and a separate test-only bypass role. This is historical/local evidence, not verification of the role used by current Hyperdrive.
- **BLOCKED — direct/inherited membership audit:** there was no live connection to query `pg_auth_members`, effective role settings, or effective privileges. Migration source does not independently audit pre-existing direct or transitive role memberships or fail if an existing `stockroom_connector` has unsafe attributes. Confirm no privileged memberships and confirm actual Hyperdrive `current_user` before deployment review.
- **PASS — application reachability review:** neither `order_items_1nf` nor `schema_migrations` is queried by Worker code. `order_items_1nf` has no connector table grant in the inspected migration; `schema_migrations` is explicitly revoked. Owner/migration access is a separate trusted path and is not used by the Worker.

## Commands executed and results

Commands were run from `step-06-neon-production` unless noted.

| Command/check | Result |
|---|---|
| `Get-ChildItem` / `rg --files` / `Get-Content` for instructions, source, migrations, tests, configs, and evidence | **PASS** — inspected the files listed above. |
| `git status --short -- step-06-neon-production` | **PASS** — found existing uncommitted Step-06 edits; preserved them. |
| Check for `.dev.vars` and `DATABASE_URL`, `TEST_ADMIN_DATABASE_URL`, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` | **BLOCKED** — `.dev.vars` absent and all three environment variables unset. Values were not printed. |
| `docker ps --format ...` | **BLOCKED** — Docker daemon unavailable (`docker_engine` pipe not found). |
| `npm.cmd run typecheck` | **PASS** — `wrangler types` and `tsc` exited successfully. |
| `npm.cmd test` | **PASS / BLOCKED** — 23 passed, 102 skipped, 0 failed. Global setup could not connect to `127.0.0.1:55432`; all Postgres-dependent suites were skipped. |
| `npm.cmd run test:workers` | **FAIL** — Workers test startup failed before tests ran: Miniflare/Vitest could not load `bufferutil`; suites also failed with `Cannot destructure property 'Console' ... as it is undefined`. 2 failed suites, 0 tests executed. |
| `npm.cmd run build` | **PASS** — Vite built 825 modules and exited 0. Wrangler emitted a sandbox `EPERM` log-file warning, but the build completed. |
| `npx.cmd wrangler deploy --dry-run --outdir .wrangler/audit-dry-run` | **BLOCKED** — dry-run did not upload or deploy; bundling/resolution failed because the sandbox denied directory access (`Cannot read directory '../../../..': Access is denied`) and the built entry could not be resolved. Wrangler also could not write its log outside the workspace. |
| Read-only inspection of `evidence/rls-policies.log`, `tests-node.log`, `migrations.log`, `typecheck.log`, `deployment-preflight.txt`, and `wrangler-dev-smoke.txt` | **PASS** — prior artifacts exist and were read; their age/context do not establish current cloud state. |
| Live database verification / migrations / deployment | **NOT RUN** — unavailable database credentials/service; migrations and deployment were not attempted. |

## Test results and coverage

- **PASS:** Node test run: 23 unit tests passed.
- **BLOCKED:** 102 tests skipped because they require the local PostgreSQL harness, and its default endpoint refused the connection. This includes RLS policy enforcement, role checks, cross-tenant matrix, transaction behavior, pagination against PostgreSQL, order writes, query capture, and transcript generation.
- **FAIL:** Workers test command failed during environment startup; no Workers tests ran.
- **PASS — historical artifact, not rerun:** `evidence/tests-node.log` records a previous run of 125 tests across 14 files, all passing. Current environment could not reproduce the database-dependent portion.
- **Coverage gap:** the current runnable unit tests do not validate a signed token against the deployed JWKS, actual Better Auth authorization-code flow, current D1 membership state in Cloudflare, the deployed Hyperdrive role, or production cross-tenant isolation. The test harness also creates/drops a named local database and global test roles; it was not run because its endpoint was unavailable.

## Remaining blockers and exact evidence needed

1. Apply a reviewed follow-up migration to remove the connector’s default DML privileges, using the role that owns the default-privilege setting; verify no unintended default grants remain.
2. From a read-only session to the intended Neon branch, capture the current `current_user`, `session_user`, role attributes, direct and recursive role memberships, effective table privileges, sequence privileges, all RLS flags/policies, and grants on `order_items_1nf` and `schema_migrations`. Do not use a BYPASSRLS owner result as proof of enforcement.
3. Using the same least-privilege connection configured in Hyperdrive, verify its role has neither superuser nor BYPASSRLS and no privileged membership. Test `current_setting('app.tenant_id', true)` inside `forTenant` and show it resets after commit on the reused connection.
4. Run the two-tenant matrix and write-denial tests against an isolated test database using the actual connector role. Demonstrate that tenant A cannot read or write tenant B rows on all six RLS tables.
5. Repair the Workers test runtime dependency/import failure and rerun the Workers tests. Resolve the sandbox limitation for Wrangler dry-run, then capture a successful dry-run/config validation. No deployment is authorized by this audit.
6. Add a migration-level or release check that rejects unsafe pre-existing connector role attributes and direct/inherited privileged memberships.

## Deployment readiness assessment

**BLOCKED for live verification and FIXES REQUIRED for least privilege.** Code typecheck and Vite build pass, but neither proves database isolation. Do not treat the archived local SQL output as current production evidence or the `neondb_owner`/any BYPASSRLS connection as proof of RLS enforcement.

## Remediation follow-up — 2026-12-05

This addendum supersedes earlier test counts and default-privilege remediation wording.

### Default privileges

- **PASS — origin:** `0006_row_level_security.sql` grants `SELECT, INSERT, UPDATE, DELETE ON TABLES` by `ALTER DEFAULT PRIVILEGES IN SCHEMA public` to `stockroom_connector`. It affects future public tables created by the role that ran that statement; it does not grant rights on existing tables or tables created by unrelated roles.
- **FAIL — scope:** the four rights permit read, insert, update, and delete on any such future table. They do not include `TRUNCATE`, and they do not enable RLS. A later table may therefore be available to the connector without tenant policies.
- **PASS — source correction:** added `db/migrations/0007_revoke_connector_default_table_privileges.sql` with the smallest correction:

  ```sql
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
      REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM stockroom_connector;
  ```

  This only removes the four future-table defaults for the role that executes it; explicit grants on the five current sales tables and staging SELECT are unchanged. Run it as the same migration role that ran 0006, because PostgreSQL default privileges are per object-creating role. Migration 0006 was left unchanged for history.
- **BLOCKED — production change:** the SQL is presented for review only. No SQL or migration ran. Confirm which role applied 0006. If that differs from the role that will run 0007, revise the SQL to target the grant-owning role and review it. Approval is required before any production change.

### Test and Workers diagnosis

- **PASS:** added `test/default-privileges.node.test.ts`; it statically asserts the original grant and exact follow-up revoke. It does not connect to a database or execute SQL.
- **FAIL — Workers test rerun:** `npm.cmd run test:workers` failed before test execution: 2 suites failed, 0 tests. The plugin could not resolve optional `bufferutil`; its fallback reported sandbox access denied for `../../../..`. Miniflare then failed loading bundled Undici because `require(...)` returned undefined for `Console`.
- **PASS — environment findings:** Node `v24.22.3` meets Miniflare's declared `>=22.12.0` engine. Installed versions include Vitest plugin `1.10.0` with Miniflare `5.20261127.0-beta`, Vite plugin `1.70.2` with nested Miniflare `5.20261123.1-beta`, and Undici `7.30.2`; optional `bufferutil` is absent. The failure is in sandboxed test-runtime module resolution/Undici interop; application tests never started.

### Checks after changes

- **PASS:** `npm.cmd run typecheck` — Wrangler types and TypeScript exited 0.
- **PASS / BLOCKED:** `npm.cmd test` — 25 passed, 102 skipped, 0 failed. The two new static tests passed; PostgreSQL tests remain skipped because `127.0.0.1:55432` is unavailable.
- **PASS:** `npm.cmd run build` — Vite built 825 modules and exited 0; Wrangler emitted an `EPERM` warning for writing logs outside the workspace.
- **FAIL:** `npm.cmd run test:workers` — startup failure above.
- **NOT RUN:** database migrations, SQL execution, remote inspection, and deployment, as instructed.

### Current readiness

**BLOCKED — EXTERNAL VERIFICATION REQUIRED.** Confirm the role that owns the 0006 defaults, review and approve the SQL above before applying it, then verify current defaults, role memberships, privileges and RLS on the intended database. PostgreSQL and Workers test blockers also remain. No live-verification claim is made.

## Database privilege investigation — read-only plan (2026-12-05)

No Neon connection was opened and no SQL was run. This section records what local artifacts can establish and provides queries for a later read-only Neon session.

### 1. Migration 0006 execution role

- **BLOCKED — exact applied role unknown:** `db/migrate.mjs` uses the login in `DATABASE_URL`; it does not issue `SET ROLE` and does not record `current_user`/`session_user` in `schema_migrations` or its output. The captured `evidence/migrations.log` records filenames and completion, not the connection identity. The migration table schema is only `(name, applied_at)`.
- `test/setup-postgres.mjs` applies migrations as `stockroom_owner` in its throwaway test DB, but that does not identify the role in the separate `evidence/migrations.log` run or any Neon branch. `NOTES.md` says the intended Neon migration owner is `stockroom_owner`/`neondb_owner`; that is documentation, not execution evidence. Therefore do not assume the names are interchangeable or that either one applied migration 0006.
- The role recorded in `pg_default_acl.defaclrole` is the role whose defaults were altered by a given statement. On Neon this catalog is authoritative for the current default ACL, but it will not by itself prove which historical process/branch ran a migration if that ACL has since changed.

Read-only identity and migration-history queries:

```sql
SELECT current_database() AS database_name,
       session_user,
       current_user,
       current_schema();

SELECT table_schema, column_name, data_type
FROM information_schema.columns
WHERE table_name = 'schema_migrations'
ORDER BY table_schema, ordinal_position;

SELECT name, applied_at
FROM public.schema_migrations
WHERE name = '0006_row_level_security.sql';
```

Interpretation: the first query identifies only the role of the verification connection, not the historical migration connection. The latter two confirm what migration history stores; the observed schema has no `applied_by` field. If an independent audit log does not exist, the historical identity cannot be reconstructed from these records alone.

### 2. All current default ACL entries affecting `public`

```sql
SELECT d.defaclrole::regrole AS object_creator_role,
       CASE WHEN d.defaclnamespace = 0 THEN '<global>' ELSE n.nspname END AS schema_scope,
       CASE d.defaclobjtype
         WHEN 'r' THEN 'tables, views, foreign tables'
         WHEN 'S' THEN 'sequences'
         WHEN 'f' THEN 'functions/routines'
         WHEN 'T' THEN 'types/domains'
         WHEN 'n' THEN 'schemas'
         ELSE d.defaclobjtype::text
       END AS object_type,
       CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE acl.grantee::regrole::text END AS grantee,
       acl.privilege_type,
       acl.is_grantable,
       acl.grantor::regrole AS grantor
FROM pg_default_acl AS d
LEFT JOIN pg_namespace AS n ON n.oid = d.defaclnamespace
CROSS JOIN LATERAL aclexplode(d.defaclacl) AS acl
WHERE d.defaclnamespace = 0 OR n.nspname = 'public'
ORDER BY object_creator_role::text, schema_scope, object_type, grantee, privilege_type;
```

Interpretation: inspect every `<global>` and `public` row for `object_creator_role = stockroom_connector` as grantee, especially object type `tables, views, foreign tables` and privileges SELECT/INSERT/UPDATE/DELETE. Global table defaults also affect objects in `public`. PostgreSQL adds per-schema defaults to global defaults, so a per-schema REVOKE cannot cancel a grant that exists globally; if both exist, remove each matching grant at its own scope. `aclexplode` reports ACL entries, not effective rights inherited through role membership. PostgreSQL documents that defaults apply only to future objects, are specific to the creating role, and that per-schema defaults add to global defaults ([ALTER DEFAULT PRIVILEGES](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html), [pg_default_acl](https://www.postgresql.org/docs/17/catalog-pg-default-acl.html)).

### 3. Direct, PUBLIC, membership-derived, and effective table rights

First list explicit ACL entries on existing public tables/views and staging objects. This includes grants to `PUBLIC` and grants to roles that may be inherited:

```sql
SELECT n.nspname AS schema_name,
       c.relname AS object_name,
       c.relkind,
       pg_get_userbyid(c.relowner) AS object_owner,
       CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE acl.grantee::regrole::text END AS grantee,
       acl.privilege_type,
       acl.is_grantable,
       acl.grantor::regrole AS grantor
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
WHERE n.nspname IN ('public', 'staging')
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
ORDER BY n.nspname, c.relname, grantee, acl.privilege_type;
```

Then enumerate direct and transitive memberships of the connector. An empty result means no membership path is cataloged:

```sql
WITH RECURSIVE membership_paths AS (
  SELECT m.member AS start_member,
         m.roleid AS granted_role,
         1 AS depth,
         ARRAY[m.member, m.roleid]::oid[] AS role_path,
         m.inherit_option,
         m.set_option,
         m.admin_option
  FROM pg_auth_members AS m
  WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'stockroom_connector')
  UNION ALL
  SELECT p.start_member,
         m.roleid,
         p.depth + 1,
         p.role_path || m.roleid,
         m.inherit_option,
         m.set_option,
         m.admin_option
  FROM membership_paths AS p
  JOIN pg_auth_members AS m ON m.member = p.granted_role
  WHERE NOT m.roleid = ANY(p.role_path)
)
SELECT pg_get_userbyid(start_member) AS member_role,
       pg_get_userbyid(granted_role) AS granted_role,
       depth,
       inherit_option,
       set_option,
       admin_option
FROM membership_paths
ORDER BY depth, granted_role;
```

Finally check effective table privileges. `has_table_privilege` includes privileges available through PUBLIC and applicable role membership; compare with the ACL and membership results above to identify their source:

```sql
SELECT n.nspname AS schema_name,
       c.relname AS object_name,
       pg_get_userbyid(c.relowner) AS object_owner,
       has_table_privilege('stockroom_connector', c.oid, 'SELECT') AS can_select,
       has_table_privilege('stockroom_connector', c.oid, 'INSERT') AS can_insert,
       has_table_privilege('stockroom_connector', c.oid, 'UPDATE') AS can_update,
       has_table_privilege('stockroom_connector', c.oid, 'DELETE') AS can_delete,
       has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS can_truncate
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'staging')
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
ORDER BY n.nspname, c.relname;
```

Interpretation: a `true` effective value can come from a direct ACL, PUBLIC, an inherited/settable role, or ownership; trace it using the prior two result sets and `object_owner`. The explicit migration grants should yield SELECT/INSERT/UPDATE/DELETE on the five normalized public business tables and SELECT only on `staging.flat_sales`; the broad default grant can affect other current objects only if it was created before them, so inspect every unexpected `true`.

### 4. Would REVOKE affect only intended access? Is it needed by the application?

- **PASS — source review:** no application query uses `order_items_1nf`, `schema_migrations`, sequences, or an unknown future table. The app's database access is fixed SQL against `categories`, `products`, `customers`, `orders`, `order_items`, `staging.flat_sales` plus catalog introspection. IDs are constructed in application code; no sequence-backed inserts were found.
- **PASS — source review:** current functionality needs SELECT on sales/staging data and INSERT for `create_order`; no current tool updates or deletes rows. Migration 0006's explicit table grants supply the required current-table rights. No feature requires future-table default DML rights.
- **PASS — bounded effect if verified:** a default-privilege REVOKE affects only future objects created by the targeted role at the targeted scope and only the listed grantee/privileges. It does not revoke current table grants or other grantees' grants. It will not clean privileges already assigned to tables created before the revoke, PUBLIC grants, or membership-derived rights; inspect and address those separately if found.
- **BLOCKED — exact creator and ACL state:** cannot confirm whether current defaults are only the migration 0006 grant, whether a global grant also exists, or whether the connector obtains additional rights via PUBLIC/membership without the read-only queries above.

### 5. Smallest corrective SQL, conditional on read-only results

The local migration 0007 currently omits `FOR ROLE`, so it acts on defaults of whichever `current_user` runs it. Use it only if that is confirmed to be the ACL-owning role. If the catalog identifies a different creator, substitute that exact role:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE <object_creator_role>
    IN SCHEMA public
    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES
    FROM stockroom_connector;
```

If and only if the catalog also shows these connector privileges in the creator's **global** table defaults, separately revoke at global scope:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE <object_creator_role>
    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES
    FROM stockroom_connector;
```

The first command is justified by the grant in migration 0006. The second must not be run merely because it is shown here; it would remove the matching global defaults across all schemas for future objects created by that role. If current objects show excess effective rights, targeted object-level REVOKEs may also be needed, after reviewing those results. None of these commands was executed. Approval is required before a production change.

## Current status after privilege investigation

- **PASS:** local source establishes the origin and scope of the grant; application code does not need default privileges on future tables.
- **BLOCKED:** historical applied role and current Neon ACL/membership/effective privilege state cannot be established from the saved artifacts. Run the read-only queries above against the intended branch to close that evidence gap.
- **NOT RUN:** all Neon SQL, production changes, migrations, deployment, and secret changes.
- **BLOCKED — EXTERNAL VERIFICATION REQUIRED:** deployment status remains blocked until live read-only results are reviewed and any production correction is separately approved.

### Query coverage clarification

Run the existing read-only queries in this order: (1) current connection identity and migration-history columns/row; (2) all global and `public` default ACL entries; (3) connector direct/transitive membership paths; (4) explicit table-like object ACLs; (5) effective table privileges. Query (1) cannot identify the historical applier because that identity was not recorded. `defaclrole` in query (2) identifies the role owning each **current** default ACL entry. The membership query reports both `inherit_option` and `set_option`; the `has_table_privilege` results are the effective table-level check including PUBLIC and applicable memberships.

The existing relation ACL/effective privilege pair covers table-level grants, but does not show column-level ACLs or sequence rights. Run these supplemental read-only queries after the existing ACL/membership queries if the goal is to inventory every possible current table/sequence grant:

```sql
SELECT n.nspname AS schema_name,
       c.relname AS table_name,
       a.attname AS column_name,
       CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE acl.grantee::regrole::text END AS grantee,
       acl.privilege_type,
       acl.is_grantable,
       acl.grantor::regrole AS grantor
FROM pg_attribute AS a
JOIN pg_class AS c ON c.oid = a.attrelid
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
WHERE n.nspname IN ('public', 'staging')
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND a.attnum > 0
  AND NOT a.attisdropped
  AND a.attacl IS NOT NULL
ORDER BY n.nspname, c.relname, a.attnum, grantee, acl.privilege_type;

SELECT n.nspname AS schema_name,
       c.relname AS table_name,
       a.attname AS column_name,
       has_column_privilege('stockroom_connector', c.oid, a.attnum, 'SELECT') AS can_select,
       has_column_privilege('stockroom_connector', c.oid, a.attnum, 'INSERT') AS can_insert,
       has_column_privilege('stockroom_connector', c.oid, a.attnum, 'UPDATE') AS can_update,
       has_column_privilege('stockroom_connector', c.oid, a.attnum, 'REFERENCES') AS can_reference
FROM pg_attribute AS a
JOIN pg_class AS c ON c.oid = a.attrelid
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'staging')
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND a.attnum > 0
  AND NOT a.attisdropped
ORDER BY n.nspname, c.relname, a.attnum;

SELECT n.nspname AS schema_name,
       c.relname AS sequence_name,
       pg_get_userbyid(c.relowner) AS object_owner,
       CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE acl.grantee::regrole::text END AS grantee,
       acl.privilege_type,
       acl.is_grantable,
       acl.grantor::regrole AS grantor,
       has_sequence_privilege('stockroom_connector', c.oid, 'USAGE') AS connector_usage,
       has_sequence_privilege('stockroom_connector', c.oid, 'SELECT') AS connector_select,
       has_sequence_privilege('stockroom_connector', c.oid, 'UPDATE') AS connector_update
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) AS acl
WHERE n.nspname IN ('public', 'staging')
  AND c.relkind = 'S'
ORDER BY n.nspname, c.relname, grantee, acl.privilege_type;
```

An empty first result means no explicit column ACL entries were found; the second still checks effective column privileges, including table-level grants. The sequence query shows both ACL entries and effective sequence rights. The current Step-06 application does not use sequence-backed IDs, but any unexpected `true` effective values should be traced before concluding least privilege.

## Sir Junaid reference repository comparison (2026-12-05)

### Reference path and access

- **PASS — path confirmed:** the GitHub main-branch root file listing contains `step-06-neon-production/`; therefore the reference folder name matches this repository. Reference: [mjunaidca/stockroom-mcp-app](https://github.com/mjunaidca/stockroom-mcp-app) (main branch root listing).
- **BLOCKED — Step06 source contents:** opening the upstream Step06 directory, README, and guessed migration paths failed through the available browser. A read-only raw GitHub GET also failed because this environment could not connect. Therefore upstream Step06 README/migration 0006 and config contents could not be inspected in this run. I make no claims about their SQL, roles, grants, RLS, or differences below. This is an access limitation, not evidence that upstream files are absent.

### Local facts versus upstream unknowns

| Requirement | This repository: confirmed source | Reference repository: evidence available |
|---|---|---|
| Step06 folder | `step-06-neon-production/` | **PASS:** exact directory name confirmed in upstream root listing. |
| README requirements | Local README lines 42–48 describes least privilege, forced RLS and transaction-local tenant context; lines 105 and 123 contain the build requirements. | **BLOCKED:** upstream Step06 README contents inaccessible. |
| Migration 0006 role attributes | `db/migrations/0006_row_level_security.sql:20–31` creates `stockroom_connector` with LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE, NOINHERIT only if it does not already exist. | **BLOCKED:** upstream migration not inspected. |
| Expected migration executor | Local migration comment `db/migrations/0006_row_level_security.sql:12–14` says run as the owner role and names `neondb_owner / stockroom_owner`. `NOTES.md:210` says `stockroom_owner` (`neondb_owner` on Neon); `NOTES.md:291` documents a DATABASE_URL owner-role command. These are declared intent/instructions, not a record of actual execution. | **BLOCKED:** no upstream migration or execution record inspected. |
| Actual historical executor | `db/migrate.mjs:11,18,30–39` connects using `DATABASE_URL`, applies SQL, and stores only migration name/time; it records no `current_user`, `session_user`, or `applied_by`. `schema_migrations` is created with `name, applied_at` at line 30. | **BLOCKED:** no upstream execution evidence accessible. |
| Default privilege scope | `db/migrations/0006_row_level_security.sql:55` uses `ALTER DEFAULT PRIVILEGES IN SCHEMA public`; this is schema-specific, not a global default-privilege command. The statement omits `FOR ROLE`, so it changes defaults for the role executing it. | **BLOCKED:** upstream 0006 not inspected. |
| Future-table access | The same line grants `SELECT, INSERT, UPDATE, DELETE` on future table-class objects in `public` to `stockroom_connector`. These privileges are broader than current explicit table grants and do not automatically enable RLS. | **BLOCKED:** upstream grant/default privilege state unknown. |
| Existing table grants | `db/migrations/0006_row_level_security.sql:50–53` grants SELECT/INSERT/UPDATE/DELETE on `categories`, `products`, `customers`, `orders`, `order_items`, and SELECT only on `staging.flat_sales`. No column or sequence grants appear in 0006. | **BLOCKED:** upstream grants not inspected. |
| RLS | `db/migrations/0006_row_level_security.sql:92–108` enables and forces RLS for five normalized public tables plus `staging.flat_sales`; its ALL policy uses the same `org_id = current_setting('app.tenant_id', true)` expression in USING and WITH CHECK. | **BLOCKED:** upstream RLS policy SQL not inspected. |
| Tenant context | `src/sales/db.ts:78–99` opens a transaction and sets `app.tenant_id` with a parameter and transaction-local flag. `src/sales/sales.ts:550–647` wraps every registered sales tool in `forTenant`. `db/migrations/0005_seed_demo.sql:3–5` sets tenant context for the seed. | **BLOCKED:** upstream tenant helper and callers inaccessible. |
| Hyperdrive configuration | `wrangler.jsonc:21–22` binds `HYPERDRIVE`; `src/index.ts:4,36,42,56` routes the Worker through that binding. `NOTES.md:7,82` claims caching off, but live Hyperdrive state remains unverified. | **BLOCKED:** upstream Wrangler/database configuration inaccessible. |

### Comparison conclusions

- **PASS — confirmed local scope:** this migration's default grant is schema-specific to `public`, grants four future-table DML permissions, and the application does not require default grants for future tables. Current application table access is explicitly granted in the same migration. The exact code references are in the table above.
- **BLOCKED — requirement-by-requirement comparison:** upstream README, migration 0006, other SQL grants, and Worker/database configuration were not retrievable, so no upstream/local match or difference can be confirmed beyond the matching directory name.
- **BLOCKED — historical Neon role:** neither local evidence nor accessible upstream content proves who actually applied migration 0006 to Neon. Do not infer it from intended role names, test setup, or source configuration.
- **Recommended smallest correction remains conditional:** after read-only catalog results identify the `pg_default_acl.defaclrole` that owns the current public default grant, revoke only the four defaults at that scope. Also inspect global defaults independently; if those ACL rows contain the same grants, a separate global revoke for the same creator role may be necessary. Existing object ACLs, PUBLIC rights, and role-membership rights require separate checks; revoking defaults does not remove rights already assigned to existing objects. The exact conditional SQL and read-only catalog queries are in the sections above. No SQL was run.

### Remaining evidence needed

1. Obtain upstream Step06 `README.md`, `db/migrations/0006_row_level_security.sql`, the other migration/grant files, and `wrangler.jsonc` from the main branch (or a local reference checkout) to finish the code comparison. The upstream root listing confirms the folder exists.
2. In Neon, run the read-only query sequence above: connection identity; `schema_migrations` columns and 0006 row; all global and public `pg_default_acl` entries with `defaclrole`; direct/PUBLIC object and column ACLs; recursive membership paths; and effective table/column/sequence privileges for `stockroom_connector`.
3. Historical identity still requires an independent migration/deployment log that recorded the Neon branch and database role at execution time. If none exists, mark historical executor **BLOCKED / unproven**; current `defaclrole` only identifies ownership of the current default ACL.

## Reference comparison status

- **PASS:** upstream main-branch listing confirms folder path `step-06-neon-production/`.
- **BLOCKED:** upstream file-level comparison and historical Neon executor identity remain unverified.
- **NOT RUN:** all Neon SQL, corrective SQL, migrations, and deployment.
- **BLOCKED — EXTERNAL VERIFICATION REQUIRED:** deployment readiness remains blocked pending upstream source access and read-only Neon results; any database correction still requires separate review and approval.
