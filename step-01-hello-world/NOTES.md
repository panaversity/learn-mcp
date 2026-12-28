https://learn-mcp-step-01.aqma.workers.dev/mcp

# Step 01 notes

A stateless remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`. Run every command below from inside `step-01-hello-world/`.

## Run it locally

```bash
npm install
npm run dev
```

The server listens at `http://localhost:8787/mcp`. To try it in the MCP Inspector, connect with the `--protocol-era modern` flag, because this server follows the 2026-07-28 spec and has no `initialize` handshake.

## Test it

```bash
npm run typecheck   # regenerates Env types with wrangler types, then type-checks src and test
npm test            # Vitest inside the Workers runtime (@cloudflare/vitest-plugin)
```

The tests check that every request gets a fresh `McpServer`, and that 20 concurrent `greet` calls each get their own name back.

## Deploy it

```bash
npx wrangler login   # once per machine
npm run deploy
```

This publishes the Worker `learn-mcp-step-01` to my own Cloudflare account. The live URL is on the first line of this file. Add it as a custom connector in claude.ai and in ChatGPT to test it there.
