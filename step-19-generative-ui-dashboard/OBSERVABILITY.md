# Observability: where to look when something breaks

The server gives three kinds of evidence. Use them in this order: find the request in the
logs, follow it in a trace, then read the durable audit row.

## 1. Logs

Workers Logs is enabled in `cloudflare.config.ts` (`observability.logs`). Every `tools/call`
that reaches a tool writes **one JSON line** (`src/telemetry.ts`):

```json
{"event":"tool_call","tool":"create_order","orgId":"org_...","userId":"user_...","durationMs":184,"result":"ok","errorType":null}
```

| Field | Meaning |
| --- | --- |
| `tool` | The MCP tool name |
| `orgId` / `userId` | The company and user from the verified token |
| `durationMs` | How long the tool call took |
| `result` | `ok`, `tool_error`, `input_required` or `protocol_error` |
| `errorType` | `null` for `ok`, otherwise the same class as `result` |

It never contains arguments, result text, emails, tokens or SQL. That is deliberate: the
same rule as the audit table, so a log search cannot leak a secret or personal data.

Useful searches in Workers Logs (dashboard: **Workers & Pages → your Worker → Logs**):

- `event:tool_call` - every tool call
- `result:tool_error` - calls the tool itself reported as failed
- `result:protocol_error` - rejected requests: bad auth, bad input, unknown tool
- `tool:create_order` - one tool, with its duration and user

The server's own `console.error` lines (queue consumer, webhook, audit write) carry only an
error name and SQLSTATE, never the message, host or row values.

## 2. Traces

Tracing is enabled (`observability.traces`). One request is one trace, and the server adds
these spans (`src/telemetry.ts`):

| Span | Attributes | What it shows |
| --- | --- | --- |
| `mcp.<method>` | `mcp.method`, `mcp.tool` | The whole JSON-RPC request |
| `db.transaction` | `db.system` | Each tenant-scoped PostgreSQL transaction |
| `queue.send` / `queue.send_batch` | `messaging.*`, `messaging.batch.size` | Publishing events or import batches |
| `queue.consume` | `messaging.destination.name` | A queue consumer handling a batch |
| `workflow.create` / `workflow.send_event` | `workflow.name`, `workflow.run_id`, `workflow.event` | Starting or signalling a report Workflow |

A slow tool shows which span is slow: a long `db.transaction` means Neon or the query; a long
`queue.send` means the queue; a `workflow.*` span is the Workflow API, not the report itself
(the report's own steps appear in its Workflow trace).

In the dashboard open **Workers & Pages → your Worker → Traces**, find the request by time,
or search the logs first and use its timestamp. Span status `error` means the operation threw;
its exception name and message are attached.

## 3. Metrics

**Workers & Pages → your Worker → Metrics** shows requests, errors, CPU time and duration.
Watch errors and p95 duration after a deploy. Queues have their own metrics (**Queues →
your queue**): backlog, retries and dead-letter counts.

## 4. The audit table

`public.audit_log` in Neon keeps one row per tool call, written after the response with
`waitUntil`: `org_id`, `user_id`, `tool`, `outcome`, `duration_ms`, `called_at`. Unlike logs
(which expire), it survives for a later review. It is tenant-scoped by row-level security, so
query it through the server's database access (a migration script or a SQL console set to the
company) rather than by hand:

```sql
SELECT tool, outcome, duration_ms, called_at
FROM audit_log ORDER BY called_at DESC LIMIT 20;
```

## Triage

1. **Find it.** Search Workers Logs by tool, user or time. Note `result` and `durationMs`.
2. **Follow it.** Open the trace for that request. The failing or slow span names the layer.
3. **Classify.**
   - `protocol_error` before any tool runs: token, scope, tenant membership or input validation.
   - `tool_error`: the handler ran and returned `isError`; its text names the safe reason.
   - Slow `db.transaction`: check Hyperdrive/Neon status (a paused branch wakes slowly).
   - Missing queue work: check `queue.send`, then `queue.consume`, then the dead-letter queue.
4. **Check the durable record.** The audit row tells you the outcome even after logs expire.
5. **Reproduce.** Run the same call against `npm run dev` with the MCP Inspector, or write a
   failing test first (`npm test`), then fix.

## From the CLI

With the Cloudflare CLI signed in, from this folder:

```bash
npx cf observability tail
npx cf o11y telemetry query
```

The exact filters are in `cf observability tail --help` and `cf o11y telemetry query --help`.

## Local development

`npm run dev` prints the same JSON log lines in your terminal. Tests run the Worker in the
Workers runtime, where spans are no-ops outside a traced request, so `withSpan` never changes
behaviour under test (`test/telemetry.test.ts`).

## References

- [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
- [Traces](https://developers.cloudflare.com/workers/observability/traces/) and [custom spans](https://developers.cloudflare.com/workers/observability/traces/custom-spans/)
- [Metrics and analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)
- [Queues metrics](https://developers.cloudflare.com/queues/observability/metrics/)
