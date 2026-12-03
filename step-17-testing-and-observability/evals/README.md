# Eval set: tool and widget selection

`prompts.json` has 33 realistic prompts, each with the tool Claude should pick (or `null` for two
prompts that shouldn't call any tool at all), and the widget it should render for the three tools
that have one. `npm run evals` sends each one to the real Claude API through the **MCP connector**
(`mcp_servers`/`tools` on the Messages API — see
[the official docs](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector)), against
your own **deployed** server, and writes `results.md`.

This is a real API call per prompt — it costs a small amount of money and needs your own real
Anthropic API key. It only checks *which tool got called* (and which widget, where relevant), not
whether the tool's actual output is correct — that's what the rest of this server's tests are for.

## One-time setup

**1. Deploy this step first.** `mcp_servers.url` must be a real, publicly reachable `https://`
address — `npm run evals` refuses to run against `localhost`.

**2. Register a test OAuth client in your deployed D1 database**, once, so this script can sign in
without going through CIMD or a browser consent screen (the same thing `test/auth.test.ts` already
does for its own tests, just against the real database instead of the test runner's). Replace
`learn-mcp-step-04-auth` only if your D1 database has a different name, and replace the resource
URL with your own deployed `/mcp` URL:

```bash
npx wrangler d1 execute learn-mcp-step-04-auth --remote --command "
insert into oauthResource (id, identifier, name, createdAt, updatedAt)
values (lower(hex(randomblob(16))), 'https://learn-mcp-step-17.<your-subdomain>.workers.dev/mcp', 'Eval runner resource', datetime('now'), datetime('now'))
on conflict(identifier) do nothing;
"
```

```bash
npx wrangler d1 execute learn-mcp-step-04-auth --remote --command "
insert into oauthClient (id, clientId, disabled, skipConsent, scopes, redirectUris, tokenEndpointAuthMethod, grantTypes, responseTypes, requirePKCE, createdAt, updatedAt)
values (lower(hex(randomblob(16))), 'eval-client', 0, 1, '[\"openid\"]', '[\"http://localhost:9999/callback\"]', 'none', '[\"authorization_code\"]', '[\"code\"]', 1, datetime('now'), datetime('now'))
on conflict(clientId) do nothing;
"
```

```bash
npx wrangler d1 execute learn-mcp-step-04-auth --remote --command "
insert into oauthClientResource (id, clientId, resourceId, createdAt)
values (lower(hex(randomblob(16))), 'eval-client', 'https://learn-mcp-step-17.<your-subdomain>.workers.dev/mcp', datetime('now'))
on conflict do nothing;
"
```

`oauthClientResource.resourceId` is a foreign key to `oauthResource.identifier` (the URL string
itself), not to its `id` column — the third command inserts that identifier directly rather than
looking up an id, which is the mistake the first version of this doc made.

`skipConsent = 1` means the eval script's sign-in goes straight from a session to an authorization
code, the same way any trusted first-party client would — no `/consent` page to drive.

**PowerShell note**: the backslash-escaped double quotes above (`\"openid\"`) are bash syntax. In
PowerShell, double the quotes instead (`""openid""`), or the CLI will mis-parse the command and
throw `Unknown arguments`.

**3. Set these in `.dev.vars`** (never commit a real API key):

```
ANTHROPIC_API_KEY=sk-ant-...
MCP_BASE_URL=https://learn-mcp-step-17.<your-subdomain>.workers.dev
```

## Running it

```bash
npm run evals
```

Each line printed is one prompt, `PASS` or `FAIL (expected X, got Y)`. The full table is written to
`results.md`.

## After the automated run

The checklist also asks for a **manual pass in claude.ai, Claude Desktop and ChatGPT**: open each
client with this server connected, try a handful of the same prompts by hand, and note pass/fail
per client below (or in `results.md`) — the automated run only covers the Claude API's MCP
connector, not what an actual chat client does with the same server.
