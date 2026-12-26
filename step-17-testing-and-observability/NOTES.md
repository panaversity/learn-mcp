# Step 17 notes

## Architecture check

I deliberately added `import { Client } from "pg";` to `src/tenant-tools.ts`, ran
`bash scripts/check-architecture.sh`, and undid the edit. The check printed:

```text
FAIL [1] only src/postgres.ts may import the pg client at runtime (type-only imports are allowed)
  src/tenant-tools.ts:2:import { Client } from "pg";
Architecture check failed.
```

With the edit undone it prints `Architecture check passed.`
