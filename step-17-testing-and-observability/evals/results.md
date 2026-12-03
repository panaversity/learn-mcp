# Eval results

The automated run (`npm run evals`, against the real Claude API's MCP connector) was not run —
no funded Anthropic API key was available this session. See `NOTES.md` for the real bugs the
build-and-wire-up process still found and fixed (an `oauthClientResource` foreign-key mistake,
PowerShell quoting, and a missing `Origin` header) even without a completed live run.

## Manual pass in Claude (claude.ai, this session's connector), against the real deployed server

6/6 passed. Each row is a real tool call made through the live `learn-mcp-step-17` connector
against `https://learn-mcp-step-17.maryamfaizan-mcp.workers.dev`, not a simulation.

| id | prompt | expected | actual | result |
| --- | --- | --- | --- | --- |
| 1 | Who's on my team right now, and what's their role? | list_company_members | list_company_members | ✅ |
| 3 | What currency and fiscal year are we set up with right now? | get_company_settings | get_company_settings | ✅ |
| 8 | What tables does this database have, and how are orders related to customers and products? | describe_schema | describe_schema | ✅ |
| 27 | I can't remember the exact product name but it's something like "widget" - what do we actually have in the catalog? | find_products | find_products | ✅ |
| 29 | Show me our recent orders in a table, newest first. | list_orders | list_orders | ✅ |
| 32 | What's the capital of France? | _(none)_ | _(none)_ | ✅ |

This also confirmed, for real, against the deployed server: token verification, tenant resolution,
the real Neon/Hyperdrive connection (`describe_schema` read the real catalog), and a widget-
rendering tool call (`list_orders`, which returned real order data — 20 rows, customers like
"James Okafor" and "Lena Fischer" — for `ui://widgets/orders-table.html`).

## What's not covered yet

- The remaining 27 of 33 prompts in `prompts.json` were not run manually (a representative spread
  across tools was chosen instead, under time constraints).
- Not run in ChatGPT (developer mode) — deferred per this course's standing policy of a single
  end-of-course batch pass across every step, not per-step.
- No automated run through the Claude API's MCP connector — see above.
