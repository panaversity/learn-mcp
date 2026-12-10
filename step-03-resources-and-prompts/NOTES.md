https://learn-mcp-step-03.faqehanoor022.workers.dev/mcp

# Step 03 — Resources and Prompts

**Live `/mcp` URL:** `https://learn-mcp-step-03.faqehanoor022.workers.dev/mcp`
**Worker:** `learn-mcp-step-03` (Cloudflare Workers)
**Server:** `stockroom-inventory-step-03` v`0.0.0`
**Transport:** MCP Streamable HTTP at `/mcp`, protocol `2026-07-28`. `createMcpHandler` is created once at module scope, and a fresh `McpServer` is built per request. No `McpAgent`, no protocol session, no note data in Worker memory.

## What this step adds

Step 03 adds the other two MCP primitives to the Step 02 notes server, without changing the four notes tools.

| Primitive | Here | Who chooses it |
| --- | --- | --- |
| Tool | `list_notes`, `get_note`, `create_note`, `delete_note` | The model |
| Resource | `note://{id}`, returning a note's text as `text/plain` | The host app or the user attaches it |
| Prompt | `summarize_notes` with optional `tag` | The user starts it |

The same KV note can be reached through a tool and through a resource. Nothing is duplicated, and reading a resource or getting a prompt never changes KV.

## How it works

### Resources (`src/notes-resource.ts`)

- `resources/list` returns every stored note as `note://{id}`, using the note title as the resource name and `text/plain` as the MIME type. Non-note KV keys are excluded.
- `resources/read note://{id}` returns `contents: [{ uri, mimeType: "text/plain", text: <note content> }]`.
- `resources/templates/list` returns the `note://{id}` template.
- An unknown note or a malformed URI (wrong scheme, empty id, extra path/query/hash) returns a recoverable `-32602` error with the URI in `data`; the server does not crash and does not change KV.

### Prompt (`src/summarize-notes.ts`)

- `prompts/list` returns `summarize_notes` with one optional argument, `tag` (`required: false`).
- `prompts/get` returns one `user` message that tells the model to gather notes with `list_notes`, use `get_note` or `note://{id}` for full text, filter by `tag` when given, and produce a concise summary that cites each note. It must say so plainly when no note matches and must not invent notes.
- Prompt arguments are strings in MCP; empty, extra, or non-string arguments are rejected with `-32602`.

### Resource list-changed notifications

- `mcp.notify.resourcesChanged()` is called only after a successful `create_note` and a successful `delete_note`. It is not called for reads, failed operations, or `NOTE_NOT_FOUND`.
- The handler is stateless, so the notice goes onto an in-process event bus and reaches only a client that has an open `subscriptions/listen` stream on the same handler instance. It is not durable, broadcast, or replayed. `subscribe` stays `false`; per-resource `notifications/resources/updated` is not implemented.
- The emission rule is covered by tests that spy on `mcp.notify.resourcesChanged`. A live `subscriptions/listen` request was acknowledged, but end-to-end delivery across requests is limited by Workers' per-request I/O isolation, so I do not claim it.

## Verification

**Local checks**

- `npm test` → **30 passed** in 2 files (`test/notes.test.ts` 8, `test/resources-prompts.test.ts` 22). Covers resources list/read/templates, unknown and malformed URIs, prompt list/get with and without `tag`, invalid arguments, no KV mutation, list-changed emission, and the Step 02 tools.
- `npm run typecheck` (`wrangler types && tsc`) → **passed**.
- `wrangler build` and `wrangler deploy --dry-run` → **passed** (dry run only, not a deploy).

**Live checks** against `https://learn-mcp-step-03.faqehanoor022.workers.dev/mcp`

- `tools/list` → `list_notes`, `get_note`, `create_note`, `delete_note`.
- `resources/list` → two real notes, `note://18793f48-…` and `note://ab576306-…`.
- `resources/templates/list` → `note://{id}` (`text/plain`).
- `resources/read note://18793f48-…` → the stored note text as `text/plain`, with `cacheScope: "private"`.
- `prompts/list` → `summarize_notes`, optional `tag`.
- `prompts/get summarize_notes` with `tag=sales` → the expected `user` message instructing the model to use the notes tools and resources and cite its sources.
- `tools/call list_notes` → two notes, `count: 2`, `list_complete: true`.
- `GET /mcp` → `405`; `POST /mcp` → `200/202`.

**Clients and screenshots**

- Works in **Claude**; use of the notes tools is verified. Claude's current resource/prompt display is limited, so the `note://` resource and `summarize_notes` are also proven server-side by tests and the MCP Inspector.
- Works in **ChatGPT** as a custom MCP server. ChatGPT currently exposes the notes tools but not MCP resources or prompts; that is recorded here, which is what the checklist asks for.
- `claude.png` and `chatgpt.png` are committed in this step's folder, verified, and cropped free of private content. Extra screenshots (`claude1.jpeg`, `claude2.jpeg`, `chatgpt1.jpeg`–`chatgpt3.jpeg`) are kept as well.
- MCP Inspector screenshots in `evidence/` show the resource read and prompt get when a client does not display them.

**Evidence:** `evidence/` holds the captured test, typecheck, build, deployment, live transcript, subscription acknowledgement, KV key list, and Inspector screenshots. No secrets are committed; `.dev.vars.example` contains placeholders only.

## Submission checklist

- [x] Fork synced with the bootcamp repo
- [x] All Step 03 code is in `step-03-resources-and-prompts/` and pushed to my fork
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] Deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Works in claude.ai / Claude Desktop
- [x] Works in ChatGPT as a custom MCP server, and this `NOTES.md` records how ChatGPT shows resources and prompts today (tools yes, resources and prompts not displayed)
- [x] `claude.png` and `chatgpt.png` are committed in this step's folder, verified, and show the required behaviour; extra screenshots are added and private content is cropped
- [x] `NOTES.md` starts with this step's live `/mcp` URL
- [x] Reflection at the end of `NOTES.md`, in my own words: what I learned, what was hard and how I got past it, and what I will learn next on my own
- [x] Tagged `step-03-done-v2` and pushed
- [ ] Submitted through the submission form once, after the final step (my action, outside this repo)

## Reflection

**Learned:** MCP separates actions, data, and reusable instructions by who chooses them: the model picks tools, the host app or the user attaches resources, and the user starts prompts; the same note can be reached through a tool and through a `note://` resource without storing it twice.
**Hard:** Understanding why filtering by tag belongs to `summarize_notes` and not to `get_note`, and why a list-changed notice only reaches a listener on the same stateless handler, took several test runs; I worked it out by reading the server code, comparing `resources/list` and `resources/read` output, and tracing the create/delete tests that spy on `resourcesChanged`.
**Next on my own:** I will read the MCP resources and prompts specification pages, then add a second prompt and a resource template for a different data type and check what Claude and ChatGPT actually display.
