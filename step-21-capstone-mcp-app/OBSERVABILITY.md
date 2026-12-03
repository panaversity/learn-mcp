# Observability: where to look when something breaks

This step added structured logs and custom traces on top of the Workers Logs/traces Cloudflare
already turns on for every deployed Worker (`"observability": { "enabled": true }` in
`wrangler.jsonc`, unchanged since step 1). This document says what each one shows and where to
find it — see the [Cloudflare dashboard](https://dash.cloudflare.com/) → **Workers & Pages** →
`learn-mcp-step-20` → **Logs** / **Traces**.

## Structured logs: `src/logging.ts`

Every `tools/call` request logs exactly one line, as JSON, from `fetch()` in `src/index.ts`:

```json
{
  "event": "tool_call",
  "tool": "remove_member",
  "orgId": "...",
  "userId": "...",
  "role": "admin",
  "tier": "shared",
  "durationMs": 184,
  "status": 200,
  "outcome": "ok"
}
```

or, on a thrown exception:

```json
{ "event": "tool_call", "tool": "...", "...": "...", "outcome": "error", "errorType": "PurchaseOrderValidationError" }
```

**What it never logs**: the call's arguments, or anything from the response body. A supplier name,
an email address, supplier terms text, a purchase order total — all of that can appear in arguments or results,
and none of it is safe to put in a log line that search tooling, support staff or a dashboard might
later surface outside the tenant it belongs to. `orgId`/`userId`/`role`/`tier` identify *who*
called, not *what* they sent or got back.

**Where this is implemented**: one place, not inside each tool handler. `fetch()`'s already-existing
per-request callback (the one `requireMcpAuth` runs after verifying the token and resolving
`TenantContext`) reads the tool name from a *clone* of the incoming request body — the real,
unread request still goes to the MCP handler untouched — times the call, and logs the result. See
`src/logging.ts`'s own comments for why a generic wrapper around every `registerTool`/
`registerAppTool` call was tried first and reverted: it collapsed every tool's zod-inferred
argument types to `any` through the SDK's overloaded signatures, a real loss of type safety for a
logging feature that didn't need one.

**Searching it**: in Workers Logs, filter on `event = "tool_call"`, then narrow by `tool`,
`outcome` or `orgId` as needed. "How many `remove_member` calls failed today?" is
`event = "tool_call" AND tool = "remove_member" AND outcome = "error"`.

## Traces and custom spans: `src/db.ts`, `src/index.ts`

Cloudflare's own [Workers traces](https://developers.cloudflare.com/workers/observability/traces/)
follow one request through everything it touches inside the Worker. Four
[custom spans](https://developers.cloudflare.com/workers/observability/traces/custom-spans/) were
added via `tracing.startActiveSpan` (imported from `cloudflare:workers`, the same module this
server already imports `env` from) to make the pieces that matter visible without reading every
line of the trace:

- **`neon.query`** (`src/db.ts`'s `withClient`, the one function every Neon call in this server
  passes through via `forTenant`/`withSharedClient`): wraps the connect/query/close lifecycle,
  tagged with which database (`neon.database`) was used. One tool call that reads and writes Neon
  several times shows several `neon.query` spans nested under it — exactly where time is actually
  spent.
- **`queue.send stock-imports`** (`src/index.ts`): wraps `STOCK_IMPORTS.sendBatch`, tagged with the
  batch size. Workflows and Events weren't chosen as extras for this capstone (see NOTES.md), so
  there's no workflow or events span here unlike the sales server this course builds elsewhere.

Open a trace for a specific `tools/call` request in the dashboard's **Traces** tab (search by time
range, or by the request's trace ID if a client surfaces one) to see which of these spans a given
tool call touched, and how long each took.

## Metrics

[Workers metrics and analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)
(requests, errors, CPU time, wall time) are automatic for every deployed Worker — no code in this
step produces them. Check the dashboard's **Metrics** tab for the Worker-wide picture (is this
Worker slow or erroring more than usual?); the structured logs above are for narrowing that down to
a specific tool and company once metrics say something is wrong.

## What this step did not add

- **No log line for queue consumers or the Workflow's own steps.** `src/index.ts`'s existing
  `console.error(...)` calls in the queue consumer's catch blocks (unstructured, pre-dating this
  step) are the only logging on that side; they were not converted to the structured format above
  in this pass. A queue message's own processing isn't a `tools/call` request, so the `fetch()`-level
  hook this step added doesn't reach it. Tracked as an honest gap, not silently extended to cover.
- **No alerting.** Nothing pages anyone on a spike in `outcome: "error"` logs. Workers Logs/Traces
  are for *looking things up after a report comes in*, not for being told something is wrong
  first — that would be a Cloudflare Logpush destination or a third-party monitoring service
  reading these same structured logs, out of scope for this step.
