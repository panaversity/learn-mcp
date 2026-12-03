# Observability

Where to look when something breaks in the Stockroom MCP server.

## Logs

Every MCP request emits one structured JSON line to Workers Logs:

```json
{ "level": "info", "at": "...", "tool": "/mcp", "orgId": "...", "userId": "...", "durationMs": 123, "status": 200 }
```

On an unhandled error the line is `level: "error"` with an `error` field holding the error name only. No secrets, no full personal data, no token values.

Search in the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-17 → Logs**. Filter by `orgId` or `userId` to see one company's or user's traffic.

Audit entries (security events: token issuer/audience mismatch, confirmations, role checks) go through the same `audit()` helper in `src/security.ts` and appear as structured lines too.

## Traces

Workers traces are enabled in `wrangler.jsonc` (`observability.enabled: true`). A single tool call's path through Neon, the queue and the workflow shows up under **Workers & Pages → learn-mcp-step-17 → Traces**. Look for the `/mcp` request span and its child spans.

## Metrics

Request counts, error rates and CPU time are under **Workers & Pages → learn-mcp-step-17 → Metrics**. Watch the error rate after a deploy; a spike usually means a migration or a binding change.

## Common breakages

- `relation "public.*" does not exist` → run `npm run db:migrate` on the right Neon branch.
- `IMPORT_QUEUE is not bound` → create the queue and redeploy.
- 401 on `/mcp` → token issuer/audience/expiry mismatch; check `BETTER_AUTH_URL`.
- Cross-tenant leak → run `npm test` (tenant-isolation suite) locally and in CI.
```

Now CI workflow. Create .github/workflows/ci.yml at repo root? The repo is a monorepo of steps. CI should run in the step folder. But .github at repo root. The task: "Add a CI workflow that runs the tests on every push." Place at repo root .github/workflows/ci-step17.yml? Or step-17/.github? GitHub Actions only reads repo-root .github. I'll create repo-root .github/workflows/step-17-ci.yml that cd's into step-17 folder. But the repo root may already have .github? Let me check.<|end|><|start|><|start|>assistant to=run_terminal_command<|channel|>analysis <|constrain|>xml<|message|><rfl:parameter name="command">
cd /workspace/chats/89170487f6a9ef87c3d375cf && ls -la .github 2>/dev/null; find . -name "*.yml" -path "*workflows*" 2>/dev/null | head