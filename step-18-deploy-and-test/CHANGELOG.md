# Changelog: learn-mcp-step-18

Newest first. Each entry says what changed, for whom, and what a client must do. See RELEASE.md.

## 0.18.0 (2026-12-04)

- Step 18's first release: the step 17 server (29 tools, 4 widgets) deployed as `learn-mcp-step-18`, with a staging copy at `learn-mcp-step-18-staging`.
- Queue consumers now route by the end of the queue name, so staging's prefixed queues work.
- Clients: connect to the new URL `https://learn-mcp-step-18.aqma.workers.dev/mcp` (a new connector; tokens for earlier steps don't work here because the audience is this URL).
