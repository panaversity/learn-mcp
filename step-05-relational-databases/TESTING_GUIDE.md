# Testing Step 05 MCP Server

## Server Status: UNVERIFIED in this cleanup (not contacted; not claiming deployment)
URL (recorded claim, not independently verified): https://learn-mcp-step-05.faqehanoor022.workers.dev/mcp

## Quick Verification (instructions; NOT executed here; not runtime evidence)

### 1. MCP Endpoint (Protected)
```bash
curl -X POST "https://learn-mcp-step-05.faqehanoor022.workers.dev/mcp" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"ping","id":1}'
```
**Expected (from source `@better-auth/mcp` + `test/auth.test.ts`, not a captured live response):** unauthenticated `/mcp` → `401` + `WWW-Authenticate`, body `missing authorization header`; non-member → `403 -32003`.
**Status:** not executed; live MCP not verified in this cleanup.

---

## Testing in Claude Desktop

### Setup Steps:

1. **Open Claude Desktop Settings**
   - Go to Settings → Developer → Edit Config
   
2. **Add the server configuration:**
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

3. **Restart Claude Desktop**

4. **Look for connection status:**
   - You should see "stockroom-step-05" in the MCP servers list
   - It may prompt you to sign in via OAuth
   - If OAuth discovery doesn't work, you might see an error

### Expected Behavior:
- Claude Desktop will attempt OAuth discovery
- You'll be redirected to sign in (if not already authenticated)
- After auth, Claude can call the sales tools

### Test Prompts (once connected):
```
- "What tables are in my sales database?"
- "Describe the schema"
- "What were my top 5 products by revenue?"
- "Show me monthly revenue"
```

---

## Alternative: Test Without OAuth (Local Dev)

If OAuth isn't working yet, you can test locally with `.dev.vars`:

```bash
cd C:/Users/pc/Desktop/learn-mcp/learn-mcp-fn/step-05-relational-databases
npm run dev
```

Then use MCP Inspector at `http://127.0.0.1:8787/mcp` to test the tools directly.

---

## If OAuth Discovery Fails

The auth endpoints returning 404 suggests Better Auth might need additional configuration. If Claude Desktop can't discover the OAuth endpoints, we may need to:

1. Check Better Auth plugin configuration
2. Verify BETTER_AUTH_URL is set correctly
3. Add explicit OAuth provider configuration
4. Check database migrations were applied

**Secret names (names only; values never printed; presence on local `.dev.vars`/Wrangler secrets NOT re-verified in this cleanup):**
- BETTER_AUTH_SECRET
- BETTER_AUTH_URL
- DATABASE_URL

**Next debugging step:** Try connecting from Claude Desktop and see the actual error message. (Not executed here; live MCP not verified.)