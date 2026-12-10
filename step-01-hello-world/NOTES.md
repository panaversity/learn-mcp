https://learn-mcp-step-01.faqehanoor022.workers.dev/mcp

# Step 01 notes

## What Step 01 demonstrates

Step 01 shows the smallest useful remote MCP server. A client can reach a TypeScript Cloudflare Worker over the internet at `/mcp`, discover what it can do, and call small well-described tools. This project uses **Stockroom Inventory**, and it has no login or tenant checks in this first step.

## What MCP is doing here

MCP, the Model Context Protocol, is a simple agreement between a client and a server. The server names its tools, explains what each tool does, gives an input schema, and returns ordinary structured results plus short text. The client does not need to know the TypeScript implementation. It asks for tool discovery and sends tool-call requests with JSON-RPC `_meta`, `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name`. This server uses remote **Streamable HTTP**, not local-only stdio. MCP `2026-07-28` does not need an `initialize` handshake or protocol session; `server/discover` can show supported versions and capabilities. Legacy `initialize` can still answer separately, but it is not the modern handshake. No data is kept in Worker memory, and this Step 01 server has no KV or database binding.

## `greet`

`greet` takes a required `name`, with a non-empty string up to 200 characters. It returns a short human-readable sentence and structured fields `greeting` and `name`. The production text observed was `Hello, OpenCode Verification! Welcome to Stockroom Inventory.`. The name returned is exactly `OpenCode Verification`. It does not write anything.

## `get_time`

`get_time` takes an optional `timezone`, an IANA name such as `Asia/Karachi`, `Europe/London`, or `UTC`, defaulting to `UTC`. It returns short text plus `iso`, `timezone`, and `formatted`. `iso` is ISO 8601 UTC output; `formatted` is human-readable local time. With `Asia/Karachi`, production returned `GMT+5`. An unknown timezone is not a server crash: `Intl.DateTimeFormat` is called inside a caught `try`, and the tool returns `isError: true` with `Unknown time zone ...`. In production, `Not/A_Real_Timezone` returned HTTP `200`, `isError: true`, and no structured result. No exact current timestamp is promised or tested.

## How requests are handled

The Worker is named `learn-mcp-step-01`; MCP server info says `stockroom-inventory-step-01@0.0.0`. `createMcpHandler` from `agents/mcp/server` is created **once at module scope** for route `/mcp`. On every request, a factory creates a **fresh `McpServer`**, registers `greet` and `get_time`, and answers that one request. The Worker `fetch` passes `request`, `env`, and `executionContext` to the handler. Nothing request-specific is stored in module scope. The tool schemas use Zod, outputs are structured, safe annotations are set, and errors are recoverable. No request or note is persisted; no `NOTES` KV in Step 01. `wrangler.jsonc` uses `@modelcontextprotocol/server`, `agents`, `zod`, `compatibility_date 2026-11-29`, no `nodejs_compat`, and no `NOTES`, D1, Neon, secrets, or routes. No secrets are needed.

## Local testing

These are **local** checks, separate from production. Source and configuration were inspected. `@cloudflare/vitest-plugin`, Cloudflare Workers test pool, `SELF`, `/mcp`, MCP `_meta`, and protocol headers are used. Tests use local test behavior only, not production KV.

- `npm.cmd run typecheck`: **PASSED**, `wrangler types && tsc`, no TypeScript errors.
- `npm.cmd test`: **PASSED**, **1 test file passed; 4 tests passed; 0 failed; 0 skipped**.
- `greet` test: **PASSED**, including **20 concurrent calls**, each keeps its own name, `greeting`, and unique `name`.
- `get_time` `Asia/Karachi` test: **PASSED**.
- `get_time` `UTC` test: **PASSED**.
- invalid timezone test: **PASSED**, `isError: true`, no crash.
- structured output and `iso` shape tests: **PASSED**, no exact current timestamp.
- `npx wrangler deploy --dry-run` was previously run separately and passed locally; production deployment in this documentation task was not repeated.

## Production verification

These are **production read-only** checks against `https://learn-mcp-step-01.faqehanoor022.workers.dev/mcp`. They are separate from local Vitest. No production data was created, updated, or deleted. No `@`. Screenshots are committed separately and checked.

- production `initialize`: **PASSED**, HTTP `200`, `stockroom-inventory-step-01@0.0.0`, `protocolVersion 2025-11-25`, `capabilities.tools.listChanged=true`.
- production `server/discover`: **PASSED**, HTTP `200`, `supportedVersions ["2026-07-28"]`, `cacheScope private`.
- production `tools/list`: **PASSED**, HTTP `200`, **exactly two tools**, `greet` + `get_time`, no other tools.
- production `greet` `name="OpenCode Verification"`: **PASSED**, HTTP `200`, `Hello, OpenCode Verification! Welcome to Stockroom Inventory.`, `name OpenCode Verification`, no `isError`.
- production `get_time` `timezone="Asia/Karachi"`: **PASSED**, HTTP `200`, `timezone Asia/Karachi`, `GMT+5`, `iso`, `formatted`, no `isError`.
- production invalid timezone `Not/A_Real_Timezone`: **PASSED**, HTTP `200`, `isError: true`, `Unknown time zone 'Not/A_Real_Timezone'. Use an IANA name like 'Europe/London', or omit it for UTC.`, no `structuredContent`.
- No production create/update/delete/KV operation in this verification.

## Claimed

- **Claude** verification complete; `claude.png` is committed and checked.
- **ChatGPT** verification complete; `chatgpt.png` is committed and checked.
- Required screenshots are present; extra screenshots are optional, not missing evidence.
- `step-01-done` tag created and pushed.
- Step 01 code committed and pushed; fork synced for this step; no pull request to the bootcamp repo.
- Production calls made were read-only; no production create, update, delete, KV, or other state-changing operation.
- Submission checklist items for this step marked claimed.
- **Official Step 01 completion claimed.** Local tests, live `/mcp`, Claude, ChatGPT, screenshots, pushed commit, and `step-01-done` tag are recorded; no extra evidence is claimed.

## Reflection

**Learned:** I learned that remote MCP tools are discovered by name, description, and schema, then called with validated arguments; separate server instances per request avoid shared state, while shared handler setup stays outside requests.
**Hard:** Keeping request-specific data isolated while reusing the handler was initially confusing; the concurrent `greet` test helped show that each call retains its own name.
**Next on my own:** I will add a new read-only Stockroom tool, test it in MCP Inspector, and verify it in Claude and ChatGPT without relying on generated code blindly.
