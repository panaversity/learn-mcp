# Changelog

Newest first. The release process is in `RELEASE.md`.

## 0.1.0 - 2026-12-23

First production release of the Stockroom sales MCP server.

### Added

- Production deployment `learn-mcp-step-18-production` with its own D1 auth database, KV namespace, Hyperdrive config, queues, Workflow and Durable Object.
- Mode-aware `cloudflare.config.ts` (`development`, `staging`, `production`) and per-environment npm scripts.

### Changed

- Queue names now include the environment (`DEPLOY_ENV`), so staging and production cannot consume each other's messages.

### Fixed

- Migration order on a fresh database: the base schema (steps 5-7) now runs before the migrations that alter it (step 8 on).

### Security

- Production secrets are set per Worker and never committed; `.dev.vars.<mode>` files stay gitignored.
