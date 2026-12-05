# Step 02: Designing Good Tools — Notes App

## What I Built
A remote MCP server on Cloudflare Workers that uses Cloudflare KV for storage. It exposes three tools:
- `create_note`: Creates a new note with a title and content.
- `get_note`: Retrieves a note by its title.
- `list_notes`: Lists all saved notes.

## Live URL
https://my-mcp-server-step-02.ahtisham-kashmiry.workers.dev/mcp

## Testing
- **ChatGPT:** Connected successfully. Created, retrieved, and listed notes using the tools. Screenshot saved as `chatgpt.png`.
- **Claude:** (Skipped because free plan only allows one connector at a time)

## What I Learned
I learned how to bind a Cloudflare KV namespace to a Worker, how to write tools that read and write data, and how to fix TypeScript errors when working with Cloudflare Workers and MCP.