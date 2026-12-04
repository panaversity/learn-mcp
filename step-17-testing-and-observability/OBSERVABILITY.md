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
