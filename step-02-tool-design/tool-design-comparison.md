# Bad vs good tool design: `note` vs `create_note`

Both tools save a note to the same Workers KV namespace. The difference is only in how they describe themselves to the model, and that is what decides whether the model calls them correctly.

- Bad: [`src/bad-design/note.ts`](src/bad-design/note.ts) (not registered on the server)
- Good: [`src/tools/create-note.ts`](src/tools/create-note.ts)

## What the model sees

Before it calls anything, the model sees only each tool's name, title, description and input schema. The handler code is invisible to it.

**Bad**

```json
{
  "name": "note",
  "inputSchema": {
    "type": "object",
    "properties": {
      "t": { "type": "string" },
      "b": { "type": "string" },
      "type": { "type": "string" }
    }
  }
}
```

**Good** (shortened)

```json
{
  "name": "create_note",
  "title": "Save a note",
  "description": "Save a new account note with a title, a body and a tag. Use this when the user asks to note, record, log or remember something about a customer, call or meeting. Each call creates a separate note; it cannot edit an existing one.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "title": { "type": "string", "minLength": 1, "maxLength": 120, "description": "A short title naming the customer and topic…" },
      "body":  { "type": "string", "minLength": 1, "maxLength": 4000, "description": "The note itself…" },
      "tag":   { "type": "string", "enum": ["call", "meeting", "follow_up", "general"], "default": "general", "description": "What kind of note this is…" }
    },
    "required": ["title", "body"]
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false }
}
```

## Side by side

| | Bad `note` | Good `create_note` | Why it matters |
| --- | --- | --- | --- |
| **Name** | `note`: a noun, could mean save, read, list or delete | `create_note`: verb plus object, matching its siblings `list_notes`, `get_note`, `delete_note` | The name is the first thing the model matches against the user's request. A vague one gets picked for "show my notes" too. |
| **Description** | None | Says what it does, when to use it, and what it can't do (edit) | The description is the contract. Without it the model guesses, and with "can't edit" it won't misuse the tool to change a note. |
| **Field names** | `t`, `b`, `type` | `title`, `body`, `tag`, each with a description and an example | The model has to guess that `t` is a title. It may put the whole note in `t`, or leave `b` empty. |
| **Required fields** | Everything optional | `title` and `body` required | The model can call with no arguments, and an empty note is saved. |
| **Limits** | None | Title 1 to 120, body 1 to 4000 characters | Bad: a pasted email thread or a blank title goes straight into KV. Good: the call is rejected with a message saying how to fix it. |
| **Allowed values** | `type` is any string | `tag` is an enum with a default | Bad: the model invents `"urgent"` or `"Phone Call"`, and lists become inconsistent. Good: four values, and the default covers the rest. |
| **Annotations** | None | Write, not destructive, not idempotent | With no hints, Claude and ChatGPT must assume the worst and may ask the user to approve every call. |
| **Result** | `"ok"` | Text summary plus structured `{ id, title, tag, createdAt }` | After "ok" the model has no id, so it can't read, quote or delete the note it just made without listing everything. |
| **Errors** | Bad input is saved, not rejected | Clear, field-specific errors (see `src/tools/errors.ts`) | Silent bad data is worse than a failed call: the model believes it succeeded. |

## Why the good version gets called correctly more often

A model picks a tool and fills its arguments in one step, using only the text it can see. Every piece of that text either removes a guess or leaves one in:

1. **Choosing the tool.** "Note down that Ali wants the price list" matches the verbs in `create_note`'s description ("note, record, log or remember"). With only `note`, the model is guessing, and with four note tools on the server it can pick the wrong one.
2. **Filling the arguments.** Named, described fields with examples tell the model exactly where each part goes. `t` and `b` don't.
3. **Getting it right first time.** Required fields, limits and enums are part of the schema the model reads, so it shapes its call to fit them. When it still gets something wrong, the server rejects the call with a fixable message, and the model retries correctly instead of saving bad data.
4. **The next step.** Returning the new id lets the model carry on ("read it back", "delete that note") without another search.

The handler code is almost the same. Good design is mostly better words and tighter schemas, and it costs a few dozen tokens per tool.

## Try it yourself

To see the difference in Claude, register the bad tool temporarily during local testing only. Add `registerBadNote(server, env.NOTES)` in `src/server.ts`, run `npm run dev`, and connect the local `/mcp` URL in the MCP Inspector. Compare the two tool listings, then ask for a note in Claude and watch which tool it chooses and what it fills in. Remove the line again before you deploy.
