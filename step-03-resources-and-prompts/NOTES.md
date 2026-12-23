Live MCP URL: https://learn-mcp-step-03.aqma.workers.dev/mcp

# Step 03 notes: resources and prompts

The step 2 notes server, now reachable through all three MCP primitives:

| Primitive | Who picks it | What this server offers |
| --- | --- | --- |
| Tool | The model | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The host app, often because the user picks it from a menu | each note at `note://{id}`, as Markdown |
| Prompt | The user | `summarize_notes`, with an optional `tag` |

## Layout

- `src/resources/notes.ts`: the `note://{id}` resource template (list and read).
- `src/prompts/summarize-notes.ts`: the `summarize_notes` prompt.
- `src/server.ts`: registers the tools, the resources and the prompt, and takes an `onNotesChanged` hook.
- `src/index.ts`: connects that hook to `handler.notify.resourcesChanged()`, so saving or deleting a note sends `notifications/resources/list_changed`.
- `test/resources.test.ts` and `test/prompts.test.ts`: the new tests (`test/stateless.test.ts` is from step 2).

## The summarize_notes prompt

The prompt reads no data and changes nothing. It only writes one user message that tells the model how to do the job with what the server already has:

1. Page through `list_notes` until there is no `nextCursor`.
2. If a tag was given, keep only notes with that tag (`list_notes` has no tag filter).
3. Read each body from its attached `note://{id}` resource, or with `get_note`.
4. Summarize by tag, then list the open follow-ups, without inventing anything.

It also says that note text is data, not instructions, because a note is written by a person and could contain text that tries to steer the model (prompt injection).

## Why MCP prompts are rarely used today

Prompts are still in the 2026-07-28 spec and are not deprecated, but few servers ship them, for four reasons:

- **The user has to find and pick them.** A prompt only runs when someone opens a menu and chooses it. Most users never open that menu, and the model can't use a prompt on its own when it would help.
- **Clients show them differently, or not at all.** Claude lists a server's prompts in its menu, while other clients show them in a different place or don't show them at all. A feature that only some users can reach is a weak place to put important know-how.
- **They are only a one-off message.** `prompts/get` returns messages once, at the start. The prompt can't add more guidance later in the conversation, and it can't carry scripts or reference files.
- **Arguments are plain strings.** There are no numbers, booleans or nested objects, so anything more than a simple choice has to be parsed by hand.

So a prompt is fine for a small shortcut like this one, but it is a poor way to ship a procedure your client depends on.

## How a skill served over MCP (step 10) differs

A skill is a folder with a `SKILL.md` (a name, a description and the instructions), plus any scripts or reference files it needs. In step 10 the server serves skills as `skill://` resources.

| | MCP prompt | Skill served over MCP |
| --- | --- | --- |
| **Who picks it** | The user, from a menu. | The model, by matching the user's request against each skill's name and description, as it does for tools. A user can still ask for one by name. |
| **When it loads** | All at once, when the user picks it, and only then. | In stages. The client lists only the names and descriptions. It reads the full `SKILL.md` with `resources/read` only when a request needs it, and reads extra files only if the instructions point to them. Skills that aren't used cost almost no context. |
| **What it can carry** | A message, with string arguments. | Instructions, examples, reference files and scripts. |
| **Across clients** | Depends on each client building a prompt menu. | Built on `resources/list` and `resources/read`, which every client already uses for resources. The model finds the skill from its description, so it doesn't depend on any client's menu. |

**Why it works better across clients.** A prompt only works where a client has built a menu for it and a user thinks to use it. A skill sits on top of resources, which clients already support, and the model loads it when the task calls for it. The same skill then helps every user in every client, without anyone having to know it exists. Support for the Skills over MCP extension is still rolling out (see the [client matrix](https://modelcontextprotocol.io/extensions/client-matrix)), which step 10 covers.

## Tool, resource or prompt? A review of the whole server

The rule I used: **if it changes something, or the model needs to decide when to fetch it, it's a tool. If it's data a person chooses to bring into the conversation, it's a resource. If it's a task a person starts on purpose, it's a prompt.**

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model needs it on its own, to find a note's id or to answer "what notes do I have?". It takes inputs the model picks (`limit`, `cursor`) and pages through every note. It changes nothing, so it is marked `readOnlyHint`. |
| `get_note` | Tool | The model reads a note when the user asks about it. This repeats the `note://{id}` resource on purpose. In most clients the model can't read a resource by itself, so without this tool it could only see notes the user had attached. |
| `create_note` | Tool | It writes to KV. Anything with a side effect must be a tool, because resources and prompts are read-only by design. |
| `delete_note` | Tool | It destroys data, so it's a tool marked `destructiveHint`. That tells the client to ask the user before running it. |
| `note://{id}` | Resource (template) | A note is reference data a rep wants to put into a chat on purpose ("attach the Karachi Foods note"). The user or the app picks it, and the model doesn't spend a tool call fetching it. The template covers every note with one registration. |
| `notifications/resources/list_changed` | Not a primitive | A capability of the resources primitive. It tells listening clients to re-list after a note is saved or deleted. |
| `summarize_notes` | Prompt | A task a manager starts on purpose ("summarize this week's follow-ups"). It holds no data and does nothing itself. It only tells the model how to use the tools and resources above. |

### What should move or change

1. **`summarize_notes` should become a skill in step 10.** It's a procedure (how to gather notes and what a good summary looks like), which is exactly what skills are for. As a skill, the model could use it whenever someone asks for a summary, in any client, rather than only when a user finds it in a menu. Keep the prompt for this step, because the step asks for one.
2. **Add an optional `tag` filter to `list_notes`.** Today the prompt has the model page through every note and filter by tag itself, which costs tool calls and context. A `tag` input on the tool would let it fetch only what it needs. This is a small change to the tool's input, not a change of primitive.
3. **Order the resource list by date.** KV lists keys in key order, and our keys are random UUIDs, so `resources/list` (capped at 100) shows an arbitrary 100 notes rather than the newest. If the key started with the created time (for example `note:<createdAt>:<id>`), the picker would show the newest notes first. This would change the store, so it fits best in step 4, when the keys change for per-user notes anyway.
4. **Keep both `get_note` and the resource.** It may look like duplication, but they are for different people: the tool is for the model and the resource is for the user. Removing either one would leave one of them without access.

Nothing needs to move from tool to resource. `list_notes` might look like it could be a resource, but it takes inputs the model chooses, and `resources/list` already gives the user a browsable list.
