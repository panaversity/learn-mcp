Live `/mcp` URL: **https://learn-mcp-step-11.faqehanoor022.workers.dev/mcp** (deployed 2026-12-07)

Verified unauthenticated: `GET /mcp` and `POST /mcp` → **401** with an OAuth `WWW-Authenticate` challenge; `/.well-known/oauth-protected-resource/mcp` → **200**; `/api/auth/ok` → **200**. Authenticated tool calls from Claude/ChatGPT are **not yet verified**; no screenshots yet.

Deployment record:
- Worker `learn-mcp-step-11`; D1 `learn-mcp-step-11-auth` (`a9034136-8479-49aa-880a-f8f26d754c89`), auth migrations already applied remotely.
- Hyperdrive `8e350d2c59ed4eca958ace4e276ec489`, caching **disabled**, connector role `stockroom_connector` (`bypassrls=false`).
- Neon: project `calm-glade-28441733` (`step 11`), branch **`step-11`** (`ep-fragrant-rice-be5livpf`), database `neondb`; migrations applied through `0010`.
- Durable Object `UserState` created with `new_sqlite_classes` (the free plan rejects `new_classes`; error 10097).
- Secrets: `BETTER_AUTH_SECRET` (48 random chars), `BETTER_AUTH_URL`.
- Fix applied during deploy: added `"alias": { "zod/v4": "zod" }` to `wrangler.jsonc` (same `ZodLazy` bundling issue as steps 4, 7 and 10).

# Step 11 — Durable Objects

## What is in this step

This implementation adds a `UserState` Durable Object for per-user draft state and rate limits. The object key includes both the verified company ID and user ID, so the same user identifier in two companies maps to separate objects. Draft mutations and rate-limit updates are serialized inside the object. The step also carries forward the tenant-scoped sales tools, auth, widgets and retrieval implementation from earlier steps.

## Local verification and deployment

No deployment or live Claude/ChatGPT connection is claimed here. Confirm the current local checks, add your own production endpoint above after deploying, and record screenshots and milestone defence evidence where required by `SUBMITTING.md`.

## Reflection — complete in your own words

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
