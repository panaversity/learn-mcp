# Step 03 notes

Live `/mcp` URL: https://learn-mcp-step-03.bashartc14.workers.dev/mcp

## Why prompts are rarely used today

Prompts are still in the 2026-07-28 MCP spec and are not deprecated. A prompt is a named message template with arguments: a person picks it, often from a slash menu, and `prompts/get` returns messages for the client to put in the chat. The server does no work itself; the model does the work after the messages arrive.

They are rare in practice for three reasons:

- **The host has to surface them.** A prompt only helps if the client lists it and gives the user a way to pick it and fill its arguments. Client support is uneven, and some clients show no prompts at all, so a server cannot depend on them.
- **They are thin.** A prompt can only return text messages. It cannot fetch data, run a query or check permissions; everything still depends on tools the model chooses afterwards. Often a good tool description or a short instruction achieves the same result.
- **They are user-started.** That fits a deliberate, repeatable task, such as this step's summary, but not know-how the model should apply when it meets a problem in the middle of a task.

This step keeps one small prompt so you can see the primitive and how it is controlled, but it is not where most reusable procedure should live.

## How a skill served over MCP differs

A skill (step 10) is also packaged by the server, but as a `skill://` resource. The server lists it in a catalog with a name and description, and the client reads the skill body with `resources/read`.

- **Who picks it.** For a prompt, the person picks it from a menu. For a skill, the model picks it: it sees the catalog, decides the task matches the skill's description, and reads it.
- **When it loads.** A prompt loads when the user runs it; its messages enter the conversation for that request. A skill loads on demand, when the model needs it, so the model can load only the skill that fits the task. The server can update a skill without asking the client to change.
- **Why it works better across clients.** Prompts depend on the host's prompt UI (listing, arguments, a slash menu), which clients implement differently or not at all. A skill uses resources, a primitive clients already need for attachments and widgets, and ordinary text, so the same catalog and `resources/read` path work in more hosts. The model discovers it without a special menu.

The trade-off is that the model has to recognise the skill from its name and description, so those need to be clear. Skills over MCP are still rolling out; check the client support matrix in step 10.

## Feature review: tool, resource or prompt?

| Feature | Primitive | Why it belongs there |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when it needs to browse notes, and it passes `limit` and `cursor` to page through them. A resource list is shown to the person in an attach picker; it is not a query the model can run while it works. |
| `get_note` | Tool | The model decides it needs one note by ID and calls it mid-task. It is read-only, so it carries `readOnlyHint: true`, but it is still model-controlled. The same note is also a resource: the tool is the model's path, the resource is the app or user's path. |
| `create_note` | Tool | It changes state, so it cannot be a resource. The model chooses it when the user asks to save something, and the write needs a validated input and a returned ID. |
| `delete_note` | Tool | It is a destructive change, so it carries `destructiveHint: true` and its description asks the user to confirm first. A resource is read-only and a prompt only returns messages, so neither can delete. |
| `note://{id}` resource and its list | Resource | A note is read-only data at a stable address, which is exactly what the app or user attaches to a conversation. The template lets a client read any note by ID, even one missing from the capped list (the list stops at 500 because this SDK's template list callback has no cursor). |
| `resourcesChanged()` after create and delete | Supporting resource behaviour, not a fourth primitive | It publishes `notifications/resources/list_changed` so a subscribed client knows to list again. It belongs with resources because resources are what changed. |
| `summarize_notes` | Prompt | The person starts it and supplies the optional `tag`; the server returns messages and does no work. That is the prompt model: user-controlled, a ready-made starting message. |
| `src/bad-tool-example.ts` | Not part of the server | It is the deliberately bad tool from step 2's comparison and it is never registered. It should stay unregistered: it exists to be compared with the good design, not exposed to a client. |

### What should move

- **`summarize_notes`:** move the reusable procedure to a skill over MCP in step 10. A prompt is fine for a task the person deliberately starts from a menu, but the skill is better for know-how the model should apply on its own, in any client, when the task calls for it. You can keep a thin prompt as a shortcut, but the procedure itself should live in the skill.
- **`get_note`:** do not move it to a resource-only design. It looks like a read, but the model cannot choose resources; the host does. Keeping the tool is what lets the model read a note when the user has not attached one. The resource is not a replacement.
- **`list_notes`:** do not move it to the resource list. The resource list serves the attach picker; `list_notes` serves the model's own browsing and pagination.
- **`create_note` and `delete_note`:** stay tools. The later improvement is a confirmation step through elicitation (step 16), not a change of primitive.
- **Prompt wording:** the line telling the model it can read `note://{id}` is slightly optimistic. On most hosts the model cannot read a resource by itself; the host attaches it. The reliable path is `list_notes` plus `get_note`, with an attached resource used when the host has already put it in context. Keep the resource mention, but treat it as conditional rather than the model's main route.
