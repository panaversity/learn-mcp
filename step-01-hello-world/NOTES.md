https://learn-mcp-step-01.fakihumar33.workers.dev/mcp

# Step 01 — Hello World: Minimal Remote MCP Server

## Live MCP Endpoint

https://learn-mcp-step-01.fakihumar33.workers.dev/mcp

## Project Overview

This project implements a stateless remote MCP server using TypeScript, the Model Context Protocol SDK, and Cloudflare Workers.

It exposes two tools:

- `greet`: Returns a friendly greeting for the supplied name.
- `get_time`: Returns the current time in an optional IANA timezone. Defaults to UTC.

## Run Locally

```bash
npm install
npm run dev

```

## Type Check

```bash
npm run typecheck
```

## Run Tests

```bash
npm test
```

The automated test verifies 20 concurrent greeting requests and checks that responses remain separate.

## Production Build

```bash
npm run build
```

## Deploy

```bash
npx cf deploy
```

## MCP Inspector

Connect using Streamable HTTP:

`https://learn-mcp-step-01.fakihumar33.workers.dev/mcp`

Test both `greet` and `get_time`.

## Client Verification

- Claude: Connected successfully. The `greet` tool was called successfully and returned `Hello, Umer!`.
- ChatGPT: Connected successfully. The `greet` tool was called successfully and returned `Hello, Umer!`.

## Reflection

**What I learned:** How to build and deploy a stateless remote MCP server using TypeScript and Cloudflare Workers.

**Hardest part:** Setting up the environment and troubleshooting Windows security restrictions. I continued development in WSL Ubuntu.

**Next self-learning goal:** Learn how to build more advanced MCP tools and connect them with AI applications.
