# Observability

Where to look when something breaks in the Stockroom MCP server.

## Logs

Every MCP request emits one structured JSON line to Workers Logs:

```json
{ "level": "info", "at": "...", "tool": "/mcp", "orgId": "...", "userId": "...", "durationMs": 123, "status": 200, "version": "..." }
```

On an unhandled error the line is `level: "error"` with an `error` field holding the error name only. No secrets, no full personal data, no token values.

`version` is Cloudflare's version id for the release that served the request (step 18), so a log line can be tied to the deploy that produced it, even after the next deploy.

Search in the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-18 → Logs** (or **learn-mcp-step-18-staging**). Filter by `orgId`, `userId` or `version` to see one company's, one user's or one release's traffic.

Audit entries (security events: token issuer/audience mismatch, confirmations, role checks) go through the same `audit()` helper in `src/security.ts` and appear as structured lines too.

## Traces

Workers traces are enabled in `wrangler.jsonc` (`observability.enabled: true`). A single tool call's path through Neon, the queue and the workflow shows up under **Workers & Pages → learn-mcp-step-18 → Traces**. Look for the `/mcp` request span and its child spans.

## Metrics

Request counts, error rates and CPU time are under **Workers & Pages → learn-mcp-step-18 → Metrics**. Watch the error rate after a deploy; a spike usually means a migration or a binding change.

## Which release is live

`GET /version` returns the Worker name, the environment (`production` or `staging`), the Cloudflare version id, its tag and when it was deployed:

```bash
curl -s https://learn-mcp-step-18.taha12ok-mcp.workers.dev/version
```

The same information is in the dashboard under **Workers & Pages → learn-mcp-step-18 → Deployments**, which also lists earlier versions and has the **Rollback** button.

## Deploys and releases

`npx wrangler deployments list` shows the versions and their ids. `npx wrangler rollback` returns production to the previous version in one step; `RELEASE.md` has the full checklist and the practice rollback.

## What to watch after a release

- Error rate and p95 duration on `/mcp` for the first ten minutes.
- `status: 401` lines: a jump means client discovery or token checks broke.
- `status: 500` lines grouped by `error` name: usually a binding or a migration.
- Eval pass rate (`npm run evals` against staging, gated by `npm run eval:gate`) before promoting.
