# Live deployment check — 2026-12-09

Read-only checks against the deployed Worker after `src/auth/pages.ts` was added and the routing fixed.

```
Worker:          learn-mcp-step-06
Version ID:      9b1adfb9-1d4e-441e-8d71-44f3d079d0c7
Base URL:        https://learn-mcp-step-06.faqehanoor022.workers.dev
Bindings:        env.AUTH_DB (learn-mcp-step-06-auth, D1)
                 env.HYPERDRIVE (09b899ade376469896224199c32c14e7)
```

| Request | Status | Notes |
| --- | --- | --- |
| `GET /mcp` | 401 | JSON, no token — the auth boundary |
| `GET /.well-known/oauth-protected-resource` | 200 | `resource` = `…/mcp`, `authorization_servers` = `…/api/auth` |
| `GET /api/auth/.well-known/oauth-authorization-server` | 200 | issuer/authorization/token endpoints |
| `GET /sign-in` | 200 | `text/html`, contains `<h1>Sign in</h1>`, posts to `/api/auth/sign-in/email`, links to `/sign-up` |
| `GET /sign-up` | 200 | `text/html`, contains `<h1>Create account</h1>`, posts to `/api/auth/sign-up/email` |
| `GET /select-company` | 200 | `text/html`, company picker |
| `GET /consent` | 200 | `text/html`, consent page |
| `GET /zzz` | 404 | `text/plain` "Not Found" — only the OAuth pages are special-cased |

Before this deploy the page paths returned an empty `404` (the Worker forwarded them to `auth.handler`,
which has no HTML pages), so nobody could sign up or sign in from Claude or ChatGPT.

Sign-up end to end (throwaway account, then deleted again):

- `POST /api/auth/sign-up/email` with a random `smoke-…@example.com` returned the new user and set a
  session cookie.
- `GET /api/auth/organization/list` with that cookie returned the personal company ("Smoke Test's company"),
  so the sign-up hook creates the company and admin membership.
- The throwaway `user`, `account`, `session`, `member` and `organization` rows were then deleted, so the
  database is left empty for the real account.

Also checked:

- `POST /api/auth/oauth2/register` (dynamic client registration) returns **403** by design: this server
  uses Client ID Metadata Documents, so clients present a metadata URL instead of registering.
- `oauthClient` in D1 has **no rows yet**, which confirms that no MCP client has completed a connection
  to this deployment — the reason the Claude/ChatGPT screenshots for this step still have to be taken.
