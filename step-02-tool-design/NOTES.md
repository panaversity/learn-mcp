Live MCP URL: https://learn-mcp-step-02.aqma.workers.dev/mcp

# Step 02 notes: the notes toolset

A stateless MCP server on Cloudflare Workers with four tools, `list_notes`, `get_note`, `create_note` and `delete_note`. The notes are stored in a Workers KV namespace bound as `NOTES`, never in the Worker's memory. Cloudflare runs many copies of a Worker and can stop any of them at any time, so memory isn't shared between requests and doesn't last.

## Layout

- `src/index.ts`: the Worker. It serves MCP at `/mcp` with `createMcpHandler`.
- `src/server.ts`: builds a fresh `McpServer` for every request and registers the four tools.
- `src/tools/`: one file per tool, plus `errors.ts`, which turns failures into clear, recoverable tool errors.
- `src/notes/store.ts`: all KV reads and writes, and the shared schemas for note ids and tags.
- `src/bad-design/note.ts`: a deliberately bad version of `create_note`, kept for comparison and **not registered**. See `tool-design-comparison.md`.
- `test/stateless.test.ts`: tests that run inside the Workers runtime.

## Run it locally

Run these commands from this folder.

```bash
npm install
npm run dev
```

`wrangler dev` serves the server at `http://localhost:8787/mcp` and uses a local copy of KV, so local notes never touch the live namespace. To try the tools by hand, open the MCP Inspector (`npx @modelcontextprotocol/inspector`), choose Streamable HTTP, and connect to that URL.

## Test it

```bash
npm run typecheck   # regenerates Worker types (wrangler types), then runs tsc on src and tests
npm test            # vitest inside the Workers runtime, with a local KV
```

The tests cover:

- a fresh server for every request;
- a full create, read, list and delete round trip;
- clear errors for invalid input and missing notes;
- a storage failure that doesn't leak internal details;
- 20 concurrent `create_note` calls that stay separate.

## Deploy it

1. Log in once with `npx wrangler login`.
2. Create the KV namespace once with `npx wrangler kv namespace create NOTES`. Put the id it prints into `wrangler.jsonc` under `kv_namespaces`. This step is already done for this fork, so skip it unless you're setting up a new account.
3. Run the checks with `npm run typecheck && npm test`.
4. Deploy with `npm run deploy`. The Worker is `learn-mcp-step-02`, so earlier steps stay live.

After deploying, connect the live URL above as a custom connector in Claude, and as a custom MCP server in ChatGPT.

## Checking tool choice

Try these prompts in order, in a fresh chat, and check which tool the model calls:

1. "Note this down: I called Ali at Karachi Foods, he wants our new price list by Friday." The model should call `create_note` with the tag `call`.
2. "Log a follow-up: send Lahore Traders the updated catalogue next Monday." The model should call `create_note` with the tag `follow_up`.
3. "What notes do I have?" The model should call `list_notes` only.
4. "What exactly did I write about Karachi Foods?" The model should call `list_notes`, then `get_note`.
5. "Delete the Karachi Foods note, the price list has gone out." The model should call `list_notes`, then `delete_note`, and the client should ask you to confirm the delete.

KV is eventually consistent: a new note can take up to a minute to show up in other regions.
