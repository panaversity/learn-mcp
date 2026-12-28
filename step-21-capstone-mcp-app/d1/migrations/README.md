# D1 migration directory

Generate the Better Auth SQLite schema from the schema-only configuration:

```bash
npm run auth:generate
```

This invokes the Better Auth CLI with `src/auth.schema.ts` and writes
`0001_auth_schema.sql` here. Review the generated SQL and confirm that it
contains the core, Organization, JWT, OAuth Provider and MCP plugin tables
before applying it. Do not hand-author Better Auth's internal plugin schema
from memory.

Apply the reviewed migration to the selected Cloudflare D1 database with
Wrangler only after the database ID and environment have been verified. See
`DEPLOYMENT.md`. Never apply staging migrations to production or vice versa.
