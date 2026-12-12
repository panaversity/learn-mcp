Live MCP URL: https://learn-mcp-step-01.asmaserver.workers.dev/mcp

# Step 01: Hello World, a minimal remote MCP server on Cloudflare - NOTES

## What I built
A remote MCP server written in TypeScript, running as a Cloudflare Worker named `learn-mcp-step-01`. It is served at `/mcp` over Streamable HTTP with Cloudflare's stateless `createMcpHandler` (from `agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server` 2.4.0, the version that `agents` 0.35.0 lists as its peer dependency). There is no auth in this step.

It has two tools:
- `greet`: takes a required `name` (1 to 100 characters) and returns "Hello, <name>! Welcome to Stockroom."
- `get_time`: takes an optional IANA `timezone` (for example Asia/Karachi, default UTC) and returns the current date and time. A wrong time zone returns a clear error that tells the model how to fix its next call.

Both tools have a title, a plain description that says when to use them, a Zod 4 input schema, an output schema and annotations (readOnlyHint and others).

## Files
- `src/index.ts`: the server. The handler is created once at module level. Its factory builds a new `McpServer` and registers the tools on every request, so nothing about a request is kept in memory. Every path except `/mcp` and `/` answers 404.
- `package.json`, `package-lock.json`: pinned versions (TypeScript 7.0.2 only for type-checking, Wrangler 4.171.0, Vitest 5.1.2) and the scripts `dev`, `test`, `deploy`, `typecheck`.
- `tsconfig.json`: strict mode, `moduleResolution: "bundler"`, `isolatedModules`, `noEmit`, and `./worker-configuration.d.ts` and `node` in `types`.
- `wrangler.jsonc`: Worker name, entry file and `compatibility_date` (no `nodejs_compat` flag).
- `vitest.config.ts`: runs tests inside the Workers runtime with Cloudflare's Vitest plugin.
- `test/stateless.test.ts`: 5 tests (below).
- `.dev.vars.example`: placeholder only. This step needs no secrets, and no real secret is committed.

## How to run, test and deploy
Run from inside the `step-01-hello-world` folder:
```
npm install
npm run typecheck
npm test
npm run dev          # local server at http://localhost:8787/mcp
npx wrangler login
npm run deploy       # public URL, add /mcp at the end
```
To inspect it: `npx @modelcontextprotocol/inspector`, choose Streamable HTTP and paste the `/mcp` URL (local or live).

## Tests (all 5 pass)
1. `tools/list` returns `greet` and `get_time`.
2. 20 concurrent `greet` calls with different names: each reply has its own name and none contains another caller's name. This is the proof that no state is kept between requests.
3. `get_time` works for Asia/Karachi.
4. `get_time` returns a recoverable error for a bad time zone.
5. OAuth discovery paths (`/.well-known/oauth-*`, `/register`) answer 404.

If the McpServer were created once at module level instead of inside the factory, concurrent requests would share one server object and its request state, so a reply could contain another user's data.

## Deploy and connect
- Deployed to my own Cloudflare account with `npm run deploy`. The workers.dev subdomain is `asmaserver`.
- Local check: the server ran with `npm run dev` and I called both tools in the MCP Inspector.
- Claude: added as a custom connector under Customize -> Connectors with the live `/mcp` URL.
- ChatGPT: not done yet.

## Problems I hit and how they were fixed
- `compatibility_date` rejected as "in the future": the installed workerd runtime supports dates only up to its build date (2026-12-01), so I set `compatibility_date` to 2026-12-01.
- workerd crashed with an access violation on Windows: I installed the latest Microsoft Visual C++ Redistributable.
- The first test timed out after 5 seconds because the Worker's first start is slow on my computer: I raised `testTimeout` to 30 seconds.
- Claude's connector said it could not register with a sign-in service: the server answered 200 on `/.well-known/oauth-*` paths, so Claude thought a sign-in existed. The server now answers 404 on every path except `/mcp` and `/`, and a test covers it.
- The MCP Inspector first connected to its own example server (`filesystem-server-default`). I added my own server with Streamable HTTP and the `/mcp` URL.

## Practice answers (write yours before opening the README answers)
Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _

## Reflection
- What I learned: (write in your own words)
- What was hard and how I got past it: (write in your own words)
- What I will learn next on my own: (write in your own words)
