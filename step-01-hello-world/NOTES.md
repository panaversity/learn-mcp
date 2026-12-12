Live MCP endpoint: https://learn-mcp-step-01.bashartc14.workers.dev/mcp

# Step 01 notes

Run these commands from this folder.

## Run locally

```sh
npm install
npm run dev
```

Wrangler prints the local address. The MCP endpoint is `/mcp` (usually `http://localhost:8787/mcp`).

## Test

```sh
npm test
npm run typecheck
```

The Vitest test runs in Cloudflare's Workers runtime and sends 20 concurrent `greet` calls, checking that each response contains its caller's name. The typecheck script refreshes `worker-configuration.d.ts` with Wrangler, then runs TypeScript without emitting JavaScript.

To explore the server interactively, connect MCP Inspector to `http://localhost:8787/mcp`, list the tools, then call `greet` or `get_time`.

## Deploy

From this folder, install the project dependencies if you have not already:

```sh
npm install
```

Check which Cloudflare account Wrangler will use:

```sh
npx wrangler whoami
```

If Wrangler says you are not logged in, sign in and authorize it in the browser:

```sh
npx wrangler login
```

Then publish the Worker. The `deploy` script in `package.json` runs `wrangler deploy`:

```sh
npm run deploy
```

Wrangler prints the deployed Worker URL. Add `/mcp` to it to get the MCP endpoint shown at the top of this file.

I learned that Wrangler publishes the Worker and its `/mcp` path is the URL clients connect to.
The hard part was finding the right connection and deployment steps; I got past it by checking the client instructions and following Wrangler's login and deploy prompts.
Next, I will learn how to design more useful MCP tools for Stockroom.
