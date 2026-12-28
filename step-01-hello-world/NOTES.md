# Step 01: notes

A stateless MCP server on Cloudflare Workers with two tools, served at `/mcp`. It has **no authentication**.

- `greet`: takes a required `name` and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (default `UTC`) and returns the current time.

Run all commands in this folder. You need Node `^22.19.0`, `^24.11.0` or `>=26`.

## Run locally

```
npm install
npm run dev
```

The server is at `http://localhost:5173/mcp` (use the port that `npm run dev` prints).

To try the tools, keep it running and open a second terminal:

```
npx @modelcontextprotocol/inspector
```

In the Inspector, add a **Streamable HTTP** server with the URL above, connect, and open **Tools**.

## Test

```
npm test
npm run typecheck
```

The test sends 20 concurrent `greet` calls and checks that each reply has its own name.

## Deploy

```
npx cf auth login
npm run deploy
```

Approve the login in your browser. The first deploy may ask you to choose a `workers.dev` subdomain (no spaces).

Current MCP URL:

```
https://learn-mcp-step-01.learn-mcp-step-01faisal-hameedworkersdev.workers.dev/mcp
```

If you change the subdomain, this URL changes too, so update it in every client.

Anyone with the URL can call the tools, so don't add private data or write actions without authentication. `cloudflare.config.ts` turns on logs, traces and issues, which may incur usage charges.

## Files

- `src/index.ts`: creates the MCP handler once and serves `/mcp`.
- `src/server.ts`: builds a new `McpServer` with both tools for every request. Don't share one server between requests.
- `test/greet.test.ts`: the concurrency test.
- `cloudflare.config.ts`: Worker name, compatibility date and observability.
