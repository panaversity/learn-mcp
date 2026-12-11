# Bad tool vs good tool: `note` vs `get_note`

The deliberately bad tool is in [`src/bad-tool-example.ts`](src/bad-tool-example.ts). It is exported but **not registered** in [`src/index.ts`](src/index.ts), so it is never exposed by the server.

## Side by side

| | Bad: `note` | Good: `get_note` |
| --- | --- | --- |
| Name | `note`, a vague noun | `get_note`, a verb and its object |
| Description | none | Says it returns one note's full text by ID, when to use it, and what happens when the ID is missing |
| Input | `input` and `id`, both `z.any().optional()` | One required `id: z.string().min(1).max(100)` |
| Output | Raw KV text, or `"Not found"` as a normal answer | `structuredContent` matching `noteSchema`, plus a short text summary |
| Errors | None; a missing note looks like a successful answer | `isError: true` with a hint to call `list_notes` |
| Annotations | None | `readOnlyHint: true` |

## Why the good version is called correctly more often

1. **The name and description are the search keys.** Some clients, including claude.ai, load tools on demand by searching tool names and descriptions for the user's words. `get_note` plus "Get one note's full text by its ID" matches requests like "read the note about Ali". `note` is a vague noun, and with no description there is little for the search to match.
2. **The schema stops bad calls early.** `z.any().optional()` accepts numbers, objects or nothing, so the handler can build keys like `note:[object Object]` and then report `"Not found"` as a success. The good schema requires a non-empty string and rejects the call before the handler runs, with a message the model can act on.
3. **One required field beats two optional ones.** The bad tool makes the model guess whether to send `input` or `id`. The good tool has one obvious argument.
4. **A missing note is recoverable.** The bad tool returns `"Not found"` as ordinary text, so the model cannot tell a missing note from an empty answer. The good tool returns `isError: true` and suggests `list_notes`.
5. **The result is usable beyond the chat.** The good tool returns structured content that a widget or a later step can consume. The bad tool returns raw text only.

## How to compare without shipping it

Do not register `registerBadGetNoteTool` in `src/index.ts`. If both tools are exposed, they compete during tool search and the comparison is muddied. To try the bad version, register it temporarily:

```ts
import { registerBadGetNoteTool } from "./bad-tool-example";

// inside createMcpServer(), after the four good tools:
registerBadGetNoteTool(server);
```

Deploy it, ask the same five prompts, then remove the import and the call before committing. The final step 02 server should expose only the four good notes tools.
