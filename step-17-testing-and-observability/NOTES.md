Live MCP URL: https://learn-mcp-step-17.<your-subdomain>.workers.dev/mcp

# Step 17 - Testing, Evals and Observability Notes

## What I added
- Copied step 16 code and renamed Worker to learn-mcp-step-17 (version 17.0.0).
- Structured observability: every /mcp request logs a JSON line (tool, orgId, userId, durationMs, status) to Workers Logs; errors logged with error name only. No secrets or full personal data.
- OBSERVABILITY.md: where to find logs, traces, metrics, and common breakages.
- evals/prompts.json: 30 realistic prompts with expected tool (and widget).
- scripts/evals.mjs + npm run evals: runs the set through the Claude API MCP connector, writes evals/results.json.
- .github/workflows/ci.yml: runs typecheck + tests on every push/PR.
- Tenant isolation suite (test/tenant-isolation.test.ts) runs in CI on every push.

## Deploy/test checklist (learner runs on Windows)
- Create Neon branch step-17 from step-16; update connection string + Hyperdrive.
- Create D1 learn-mcp-step-17-auth; migrate remote.
- Set secrets: BETTER_AUTH_SECRET, CONFIRMATION_SECRET.
- Deploy: npm run build:widgets && npm run deploy.
- Run tests in CI (push to fork) and locally (npm test).
- Run evals: set ANTHROPIC_API_KEY + MCP_SERVER_URL, npm run evals.
- Capture screenshots claude.png/chatgpt.png showing passing CI, eval results, and a trace.
- Tag step-17-done and push.
