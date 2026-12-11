https://learn-mcp-step-02.bashartc14.workers.dev/mcp

# Step 02: Tool design

## What I built

Replaced the demo tools with a notes toolset backed by Workers KV:

- `list_notes` returns short previews and IDs.
- `get_note` returns one note's full text.
- `create_note` saves a note and returns its ID.
- `delete_note` permanently deletes a note by ID.

The tools use tight Zod input schemas, structured output with short text summaries, and annotations for read-only and destructive behaviour. Missing notes and storage failures return recoverable `isError` results instead of throwing.

The step was moved from Wrangler to the `cf` CLI with the Cloudflare Vite plugin. The notes are stored in the KV namespace `learn-mcp-step-02-notes`, bound as `NOTES` in `cloudflare.config.ts`.

## Checks

- `npm run typecheck` passes.
- `npm test` passes (4 tests).
- Remote `tools/list` shows only the four good notes tools.
- A create/delete round trip worked against the deployed Worker.

Practice: (add your answers to the fifteen practice questions here)

## Reflection

I learned how tool names, descriptions, schemas and annotations change the model's ability to pick and call the right notes tool, and why state has to live in KV instead of the Worker's memory.
The hard part was moving the step from Wrangler to the `cf` CLI and Vite plugin, including fixing a broken TypeScript 7 install; I got past it by reinstalling the TypeScript packages and re-running the typecheck and tests.
Next I will practise these tools in Claude and ChatGPT, then learn how resources and prompts work in step 3.
