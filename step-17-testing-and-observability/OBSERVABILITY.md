# Observability — Step 17

Three layers, all on by default:

1. **Workers Logs** (`wrangler.jsonc` `observability.logs`, `enabled`, `invocation_logs`, `head_sampling_rate: 1`)
   — every request + every emitted log line, queryable in the Cloudflare dashboard / `wrangler tail`.
2. **Workers Traces** (`observability.traces`, `enabled`, `head_sampling_rate: 1`) — per-request distributed
   traces; our custom spans appear inside them. (MCP is note: the AGENTS stack prefers **OpenTelemetry**-style
   export in production; Workers Traces + structured JSON here are the built-in equivalent.)
3. **Structured JSON logging** from `src/observability/observability.ts` — one JSON object per line on stdout.

Everything is **redacted**: no secrets, no PII. See "Redaction" below.

---

## Structured tool-call logging (every tool call)

`src/observability/instrument-server.ts` patches `McpServer.registerTool` once per request in
`src/index.ts#makeServer` (`instrumentServer(server, { userId, orgId })`) **before any tool is registered**. Since
`@modelcontextprotocol/ext-apps` `registerAppTool` delegates to `server.registerTool`, widget tools are covered
too. Every tool handler is wrapped; **behaviour is unchanged** (same args in, same result out, same rethrow).

One `event:"mcp.tool_call"` JSON line per call:

```json
{
  "timestamp": "2026-12-04T12:00:00.000Z",
  "level": "info",
  "event": "mcp.tool_call",
  "tool": "get_sales_summary",
  "userId": "user-7f3a…",            // opaque internal id from verified token; NEVER email/name
  "orgId": "org-9c2b…",              // opaque internal company id; not secret; NEVER from tool input
  "requestId": "b3c1…",              // per-call correlation id
  "durationMs": 42,                  // wall-clock
  "result": "ok",                    // "ok" | "error" | "rejected"
  "errorType": null                  // error CLASS name only (e.g. "OrderValidationError"); never message/row data
}
```

- `result: "rejected"` = input-schema/param rejection; `"error"` = tool returned `isError:true` or threw.
- **`userId`** is the internal id, not PII email/name. Requirement asks for user id; it is never an email/name.
- **NOT logged:** tool arguments, tool results/structuredContent, SQL, bound params, row data, customer data, emails,
  names, tokens, API keys, `Authorization`, cookies, connection strings, `ANTHROPIC_API_KEY`, `BETTER_AUTH_SECRET`.
- A tool-call log NEVER breaks the tool call (emit is wrapped in try/catch).

## Custom spans (DB / queue / workflow)

`withSpan(name, attributes, fn)` (`src/observability/observability.ts`) emits `span.start` + `span.end` JSON lines
with `spanId`, `traceId`, `durationMs`, `status` (`ok`|`error`), `errorType`, and scrubbed attributes. Failures are
rethrown after `span.end`. No secrets/PII in attributes. Native Workers Traces are enabled too.

Span names (prefix = category):

| Category | Spans |
|---|---|
| **db.** | `db.transaction` (Postgres `forTenant`: BEGIN→set_config→…→COMMIT/ROLLBACK; src/tenant/db.ts), `db.d1.member` (membership re-check on D1) |
| **queue.** | `queue.send` (Cloudflare Queue producer; events + order-import) |
| **workflow.** | `workflow.outbox_drain` (transactional-outbox drain), `workflow.event_consume` (event queue consumer + fan-out), `workflow.order_import` (order-import pipeline; `consumeOrderImportDeadLetter` rides inside its caller) |

`forTenant` already emits `db.transaction`, so every DB access inherits a span. Order-import and event consumers
wrap the whole pipeline in a `workflow.*` span. (This step-15-derived codebase has no separate Cloudflare Workflow
*class*; "workflow" spans wrap the workflow-shaped pipelines. Queue **consume** spans are added at the pipeline
level; producer `queue.send` spans are on the adapters.)

## Redaction (no secrets / no PII)

- Tool-call logs are a **fixed allow-list**; only `tool`, opaque `userId`, opaque `orgId`, `requestId`, `durationMs`,
  `result`, `errorType` are emitted. Arguments/results are never passed to the logger.
- `scrub()` recursively redacts any key matching `secret|password|passwd|token|api[_-]?key|apikey|authorization|
  auth[_-]?header|cookie|credential|private[_-]?key|connection[_-]?string|conninfo|dsn|session[_-]?id|email|e-mail|
  phone|address|ssn|dob|card[_-]?number|cvv`, caps depth/length, only applies to free-form attribute objects.
- `errorTypeOf()` returns the error **class/code**, never `err.message` (messages can embed row data/secrets).
- Order-import failure reasons are sanitized + truncated (`safeOrderImportFailureReason`, `MAX_SAFE_FAILURE_REASON_CHARS`).
- Webhook **secrets** are stored in the DB/DO but never returned or logged; outbox `reason` never includes payload.
- Connection strings (`HYPERDRIVE.connectionString`, `DATABASE_URL`, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_*`)
  are consumed but **never logged**; `connectPg` throws a message that says "value not shown". `.dev.vars` is
  git-ignored; only `.dev.vars.example` with placeholders is committed.
- `orgId`/`userId` are **internal opaque ids**, not secrets; PII like `email`/`name`/customer details are never logged.

## Log levels / sampling

`emit(level, event, fields)`. `mcp.tool_call` + `span.*` are `info` (`error` level for `span.end` with
`status:"error"`). `head_sampling_rate: 1` for the bootcamp; lower `observability.logs/traces.head_sampling_rate`
in production. GlobalSetup/test logs are separate from runtime logs.

## Operational queries (Workers Logs)

- Errors: `event == "mcp.tool_call" AND result == "error"`. Rejections: `result == "rejected"`.
- Slow calls: `event == "mcp.tool_call" ORDER BY durationMs DESC`. Per-tool: `GROUP BY tool`.
- Span failures: `event == "span.end" AND status == "error"`. Span latency: `span == "db.transaction"`, etc.
- Per-user/per-org: `GROUP BY userId` / `orgId` (opaque ids only).

## Testing

`src/observability` is pure + framework-free; `setLogSink(fn)` captures emitted JSON lines in tests. (This step's
tool-level logging is exercised via the MCP integration + two-user isolation tests; no log line ever contains a
secret/PII, asserted by construction.)

## Not run here

Workers Logs/Traces require a deployed Worker (`wrangler deploy` + dashboard) to inspect; `wrangler tail`; no
production in this environment. Nothing here is a fabricated trace.
