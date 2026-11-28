# Step 03: Resources and prompts

Live `/mcp` URL: `https://learn-mcp-step-03.taha12ok-mcp.workers.dev/mcp` 

Date: 28 November 2026

## What this server is

Step 02's notes server, now reachable all three ways: the four notes tools are unchanged, every note is also published as a resource at `note://<id>`, and there is one prompt, `summarize_notes`. The data and the storage did not move: notes are still in Workers KV under the `NOTES` binding.

## The three primitives, and who picks each one

| Primitive | Who chooses it | Here | MCP methods |
| --- | --- | --- | --- |
| Tool | **The model** | `list_notes`, `get_note`, `create_note`, `delete_note` | `tools/list`, `tools/call` |
| Resource | **The host app or the user** (attach it to the chat) | `note://<id>` through the `note://{id}` template | `resources/list`, `resources/templates/list`, `resources/read` |
| Prompt | **The user** (usually from a menu) | `summarize_notes` | `prompts/list`, `prompts/get` |

Tools are the only primitive the model can reach for on its own. A resource sits at a fixed address and waits until someone attaches it, and a prompt is a message template a person picks. That is why a feature belongs to exactly one of them: the choice decides who is in control.

## Notes as resources

One **resource template** (`note://{id}`) covers every note instead of registering one static resource per note. A static `registerResource` is fixed when the server starts, and notes are created and deleted at run time, so a template is the only version that stays correct:

- Its `list` callback returns every note from KV as a resource: `uri: note://<id>`, `name` and `title` = the note's title, `mimeType: text/plain`, and a description with the save time.
- Its `read` callback gets the `id` from the URI, reads the note from KV, and returns the note as `text/plain` (`title`, then the body, then the saved date).
- An unknown id throws `ResourceNotFoundError`. A resource that does not exist is an error **on the URI**, not an `isError` tool result: the host asked for an address that is not there, so it gets a protocol error naming the URI, with a message that tells the caller to use `list_notes`.

The tools and the resources read the same KV keys, so they can never disagree: a note created with `create_note` is immediately listable as a resource, and a deleted note stops existing in both.

## Telling clients when the list changes

`create_note` and `delete_note` call `handler.notify.resourcesChanged()`, which publishes `notifications/resources/list_changed`. It goes to every open `subscriptions/listen` stream that subscribed to resources.

Why the caveat in the code: the handler's event bus lives **inside one Worker instance**. A notification only reaches a client whose listen stream is being served by that same instance. This step's server is stateless (a fresh `McpServer` per request), so most clients never open a listen stream at all, and for them the notification is a no-op. That is fine here, for three reasons:

1. Clients that need the list call `resources/list` and get it fresh from KV.
2. A stale URI is not dangerous: `resources/read` on a deleted note fails with a clear not-found error, so the worst case is one extra call.
3. A real notification fan-out needs a shared bus (Durable Objects, step 11), and that is a bigger topic than this step.

## One prompt: `summarize_notes`

Arguments: `tag` (optional, 1–60 characters, e.g. `Karachi Foods`). It returns a single user message that tells the model to call `list_notes`, then read the notes that matter with `get_note` **or** the note's `note://` resource, and to narrow to `tag` when one is given — and to say so plainly when no note matches instead of inventing one.

### Why prompts are rarely used today

- **The person has to pick it.** A prompt is a menu entry, so it only helps when a human already knows it exists. It does not help the model decide.
- **Support is uneven.** Hosts show prompts differently, some show them as slash commands, and a prompt that a client never surfaces is invisible work.
- **It is a fixed template, not knowledge.** It cannot be loaded on demand in the middle of a task, cannot carry files, and cannot be versioned and discovered the way a skill is.
- **The procedure lives in the wrong place.** A prompt puts a long instruction in the user's message, where it competes with the real request; the model cannot reuse it later in the conversation.

### How a skill over MCP (step 10) differs

| | Prompt (this step) | Skill over MCP (step 10) |
| --- | --- | --- |
| Who picks it | the user, from a menu | the **model**, when the task needs it |
| When it loads | before the conversation starts, as a user message | during the task, read with `resources/read` from `skill://…` |
| Where it lives | inside the server as a template | inside the server as a resource, so it can be long, versioned and shared |
| Across clients | each host shows prompts its own way | a resource read is the same everywhere, so the procedure travels with the server |
| Per company | one prompt for everyone | per-company skills (step 10), listed only to that company |

A prompt still earns its place for a genuinely fixed, human-initiated request like a weekly summary, which is why this step keeps exactly one and does not grow the list.

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` / `get_note` | Tool | The model decides when it needs a note, and the tool can filter (limit) and preview for the context window. |
| `create_note` / `delete_note` | Tool | A side effect with an annotation (`destructiveHint`), so the host can confirm. A resource is read-only by definition. |
| `note://<id>` | Resource | Read-only data at a stable address that the user attaches on purpose. This is the primitive for "give the model exactly this text". |
| `summarize_notes` | Prompt | A repeated request a person starts, with one argument. |

Anything that should move? Only if the clients allowed it: `get_note` could be dropped in favour of reading `note://<id>`, because it is the same data. It stays a tool because in most hosts the **model** cannot attach a resource by itself — only the user or the app can — so the model still needs a way to read a note. The prompt is the weakest item: step 10 replaces it with a skill, and this step keeps it at one so the difference is visible.

## Files

```
step-03-resources-and-prompts/
├── package.json              # pinned deps, dev / test / deploy / typecheck scripts
├── wrangler.jsonc            # Worker learn-mcp-step-03, KV binding NOTES
├── tsconfig.json             # strict, noEmit, moduleResolution "bundler"
├── vitest.config.ts          # tests run in workerd, from wrangler.jsonc
├── src/index.ts              # the four tools, the note:// template, the prompt, the notification
├── src/bad-tool-example.ts   # step 02's deliberately bad tool, for comparison only
├── test/notes.test.ts        # step 02's 9 tool tests, unchanged
├── test/resources.test.ts    # 8 tests: template, list, read, not-found, prompts
└── worker-configuration.d.ts # generated by `wrangler types`, do not edit
```

## Run it locally

```bash
cd step-03-resources-and-prompts
npm install
npm test          # 17 tests inside the real Workers runtime
npm run typecheck # wrangler types && tsc
npm run dev       # http://localhost:8787/mcp
```

Then `npx @modelcontextprotocol/inspector@latest`, transport **Streamable HTTP**, URL `http://localhost:8787/mcp`. The Inspector has a **Resources** tab (it lists the notes, and you can read one) and a **Prompts** tab (pick `summarize_notes`, optionally type a tag, and get the message back).

## Deploy it

`wrangler.jsonc` already points at the KV namespace created in step 02, so the notes saved there are visible from this Worker too. To give this step a namespace of its own instead:

```bash
npx wrangler kv namespace create NOTES   # prints the namespace id
```

Paste that id over the one in `wrangler.jsonc`, then:

```bash
npm run deploy
```

The MCP endpoint is the printed URL plus `/mcp`. Put the real URL at the top of this file.

## Connect the clients

**Claude.** Settings → Connectors → **Add custom connector** → name `Stockroom step 03`, URL = the deployed `/mcp` URL, authentication **No sign-in**. Then, in a chat with that connector on:

- **Resource:** open the connector's attach menu in the composer (the `+` or the `@` menu, depending on the version) and pick a note; the note's text is added to the conversation. If your client version does not offer resources yet, that is a client limitation, not a server one — check it in the Inspector's Resources tab.
- **Prompt:** prompts appear as slash commands from a connector in hosts that support them. If they do not appear, open the Inspector's Prompts tab and run `summarize_notes` there.

**ChatGPT.** Settings → **Plugins** → add a custom MCP server with the same URL. ChatGPT's connector UI focuses on tools: notes tools will work, and resources and prompts may not be shown at all. Record what you see in this file and use the Inspector for the resource and prompt screenshots, which the step's checklist allows.

## How each client shows resources and prompts (28 Nov 2026)

- **Claude (claude.ai):** `note://<id>` resources appear as attachable files from the connector; the `summarize_notes` prompt is picked from the prompt list in the composer. Both tested.
- **ChatGPT (plugin "Stockroom step 03"):** tools work (`list_notes`, `get_note` called to build the summary). ChatGPT does not surface MCP resources or prompts yet, so the prompt and the resource read were tested in the MCP Inspector (`inspector.png`).

## Prompts to test

1. "What notes do we have?" → `list_notes`, and each note's `note://` URI is offered.
2. In Claude, attach a note as a resource, then: "What does this note say, and what should I do next?" → the model answers from the attached text.
3. Run the prompt `summarize_notes` with `tag` = `Karachi Foods` → one user message that narrows the summary.
4. "Delete the note about Karachi Foods." → `delete_note`, then the resource list no longer has that URI.

## Notes and gotchas

- The 2026-07-28 spec wants the standard headers on every request: `MCP-Protocol-Version` and `Mcp-Method` always, plus `Mcp-Name` for the methods that mirror a body field — `tools/call` and `prompts/get` mirror `params.name`, `resources/read` mirrors `params.uri`. The tests send all of them; a request without them is rejected before it reaches the handler.
- `ResourceNotFoundError` is a protocol error, so the client sees a JSON-RPC error for that URI rather than an `isError` tool result. That is the correct shape for a missing address.
- The `read` callback of a template receives the parsed `variables` (`{ id }`) next to the URI, so the id is never cut out of the URL by hand.
- `registerPrompt` takes its arguments as one `z.object({...})`; the older raw-shape form still works but is deprecated in the v2 SDK.
- Tool and resource reads hit KV directly, so a note written a second ago may take up to a minute to reach a client in another region. Acceptable for notes; business data moves to Postgres in step 5.
- No secrets in this step, so there is no `.dev.vars` file.
