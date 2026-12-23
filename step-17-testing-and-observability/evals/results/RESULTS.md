# Step 17 eval results

**Status: NOT RUN in this environment.** No Anthropic key is available here, so no
results have been produced. Nothing below is a fabricated or estimated number.

Run with:

```bash
# 1. .dev.vars (project root; git-ignored):
#    ANTHROPIC_API_KEY="sk-ant-..."
#    STAGING_MCP_URL="http://127.0.0.1:8787/mcp"   # or your deployed staging /mcp
# 2. start a staging server (npm run dev) and apply DB migrations, then:
npm run evals                 # (a) choice-only + (b) read-only run
npm run evals -- --choice-only
npm run evals -- --readonly-run
```

When run, this file is regenerated with a per-prompt results table
(see `evals/run-evals.mjs` → `renderTable`) and machine-readable
`results.json` + `choice-only.json` + `readonly-run.json` land next to it.

## Results

<!-- results table appears here after `npm run evals`; intentionally empty until run -->
