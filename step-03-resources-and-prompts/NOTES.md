https://learn-mcp-step-03.fakihumar33.workers.dev/mcp

# Step 03 notes

- Resource template listing is intentionally limited to 100 notes, so `resources/list` returns at most 100 `note://{id}` entries. Any note can still be read by its ID through `note://{id}`, even if it is not in that list.
- `@modelcontextprotocol/server` 2.4.0 does not preserve cursor pagination from resource template list callbacks: its `resources/list` handler concatenates the callback's `resources` and ignores any `nextCursor` the callback returns.
- The `list_notes` tool still supports cursor pagination (`limit` and `nextCursor`) over all notes in KV.
- The handler uses an in-memory event bus shared within one handler instance (one Worker isolate with the lazy singleton), and `create_note` / `delete_note` call `notify.resourcesChanged()` to publish `resources_list_changed` on it. `registerResource` advertises `resources.listChanged: true`.
- Cloudflare Workers prevents a different request from writing to an SSE stream owned by another request, even within the same isolate: `subscriptions/listen` creates its response stream in the listen request, and a notification published by a tool call tries to enqueue onto that stream from the tool call's request context, which workerd rejects with "Cannot perform I/O on behalf of a different request". `agents` 0.37.0 also rejects a custom `bus` option. Therefore cross-request `notifications/resources/list_changed` delivery is not reliable with `@modelcontextprotocol/server` 2.4.0 + `agents` 0.37.0 on Workers.
- Resource listing and reading still work normally; `cacheHint: { ttlMs: 0, cacheScope: "private" }` helps avoid stale cached content when clients refresh their resource list.
- Durable Objects (a WebSocket pub/sub hub, introduced in step 11) or the event and polling mechanisms in step 15 are possible future solutions for reliable cross-request notifications, but they are not part of step 03.

## Why MCP prompts are rarely used, and how step 10 skills differ

Prompts are still part of the MCP specification (`prompts/list` and `prompts/get`), but they are rarely used: a person must pick one from a client menu, and clients differ in how much of that menu they surface. `summarize_notes` returns a user message of instructions, not a finished summary, so the model does the work in the chat after the user starts it.

Step 10's Skills over MCP extension (`io.modelcontextprotocol/skills`, Beta) takes a different approach: the server offers packaged know-how through `skills/list` and `skills/get`, with skill files read through `resources/read` (`@modelcontextprotocol/server/ext/skills` provides the handlers). A client asks the user to approve a skill before loading it, and the model loads it when the task needs it (progressive disclosure) rather than the user having to start a fixed template. That fits how models work today better than a user-picked prompt, though the extension is still Beta and client support varies (see the [extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)); keeping the notes tools as a portable path to the same data matters for clients that don't show prompts or skills yet.

## Tool, resource or prompt?

- `list_notes`, `get_note`, `create_note`, `delete_note` are **tools**: the model decides when to list, read, create or delete a note, and each has tight input/output schemas and annotations. `list_notes` and `get_note` stay as the portable read path even when a client doesn't show resources.
- `note://{id}` (with its resource template and `resources/list`, `resources/read`) is a **resource**: read-only data at a stable address that the app or user chooses to attach. Reading it changes nothing; any future write or view counter belongs in a tool.
- `summarize_notes` is a **prompt**: a user-picked message template with an optional `tag` argument that tells the model which notes tools and resources to use. It does not summarize on the server and has no side effects.

Nothing needs to move in this step. If the server later grows a repeatable multi-step procedure (such as Stockroom's monthly sales review in step 10), that know-how should move from a prompt to a skill served over MCP, so the model loads it only when the task calls for it.

## Three reflections

- **Tools vs Resources:** Tools perform actions, while resources provide read-only information.
- **Prompts vs Skills:** Prompts are manually selected by users, while skills can be loaded on demand when a task requires them.
- **Notifications:** I learned how MCP resource-change notifications work and discovered Cloudflare Workers' cross-request I/O limitation.
