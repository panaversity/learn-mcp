# mcp-worker

Minimal remote MCP server on Cloudflare Workers. Streamable HTTP at `/mcp`, no auth.

- Stateless `createMcpHandler` from `agents/mcp/server` (not `McpAgent`)
- MCP SDK v2: `@modelcontextprotocol/server@2.4.0`, the exact peer dependency of `agents@0.34.1`
- The handler is created once at module level (`src/index.ts`). `createServer()` (`src/server.ts`) builds a new `McpServer` and registers tools on every request. Keep request data out of module scope.

## Run locally

    npm install
    npm run dev          # http://127.0.0.1:8787/mcp

Test with MCP Inspector (`npx @modelcontextprotocol/inspector`, transport: Streamable HTTP) or curl:

    curl -s -X POST http://127.0.0.1:8787/mcp \
      -H 'Content-Type: application/json' \
      -H 'Accept: application/json, text/event-stream' \
      -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

## Deploy

    npx wrangler login
    npm run deploy

Your endpoint is `https://mcp-worker.<your-subdomain>.workers.dev/mcp`.

## Notes

- Only `/mcp` is served; other paths return 404.
- Default Host/Origin checks allow localhost and `workers.dev`. For a custom domain or browser clients on other origins, set `allowedHostnames` / `allowedOriginHostnames` in the `createMcpHandler` options.
- There is no auth. Anyone with the URL can call the tools. Add auth before exposing anything sensitive.
- To add a tool, create `src/tools/<name>.ts` exporting a `register...(server)` function and call it from `createServer()`.
- Upgrading: when you bump `agents`, re-check `npm view agents peerDependencies` and pin `@modelcontextprotocol/server` to match.
