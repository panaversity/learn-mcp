# Step 01: Hello World — Minimal Remote MCP Server

## What I Built
A remote MCP server on Cloudflare Workers. I modified the default template to replace the calculator tools with a `hello_world` tool. I connected it to Claude.

## Live URL
https://my-mcp-server.ahtisham-kashmiry.workers.dev/mcp

## Testing
- **Claude:** Connected successfully. Asked "say hello to Ahtisham", Claude used the `hello_world` tool and returned "Hello, Ahtisham!". Screenshot saved as `claude.png`.
- **ChatGPT:** (Skipped — requires Business/Enterprise plan)

## What I Learned
I learned how to create a Cloudflare Worker, modify the MCP tool definition in TypeScript, deploy it using `wrangler deploy`, and add a custom connector in Claude.