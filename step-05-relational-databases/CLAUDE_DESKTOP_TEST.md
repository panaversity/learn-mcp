# Claude Desktop Connection Test

## Server Configuration

Add this to your Claude Desktop MCP config:

```json
{
  "mcpServers": {
    "stockroom-step-05": {
      "url": "https://learn-mcp-step-05.faqehanoor022.workers.dev/mcp",
      "transport": {
        "type": "streamable-http"
      }
    }
  }
}
```

## Expected Behavior

Since the server uses Better Auth with the MCP plugin and CIMD:
- Claude Desktop will attempt to connect to `/mcp`
- It will get the "missing authorization header" response
- It should then initiate the OAuth flow through Better Auth's MCP-specific endpoints
- You'll be redirected to sign in (or create an account with email/password)
- After authentication, you'll select your company
- Claude can then call the sales tools

## If It Works

Take a screenshot showing:
- Schema description OR
- A business question being answered

Save as `claude.png` in the step-05-relational-databases folder (checklist expects `claude.png` + `chatgpt.png`; **currently no `claude.png`, and the untracked `claude.jpeg` is not a substitute; nothing created in this cleanup; content/privacy not checked**).

## If It Fails

Tell me the exact error message you see, and we'll debug from there.

The 404s on traditional OAuth discovery endpoints might be normal - Better Auth's MCP plugin uses a different flow.
