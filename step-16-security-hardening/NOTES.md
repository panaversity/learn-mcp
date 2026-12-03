Live MCP URL: https://learn-mcp-step-16.<your-subdomain>.workers.dev/mcp

# Step 16 - Security Hardening Notes

## What I hardened
- Added `src/security.ts`: HMAC-sealed confirmation tokens (org/user/tool/args/expiry bound), audit logging, untrusted-data marking, secret redaction.
- `clear_draft` and `approve_report` now require two-call confirmation with exact confirmation text and a sealed requestState token. Tampered, expired, cross-user, cross-company, wrong-tool, or changed-args confirmations are refused.
- `/mcp` auth now refuses tokens with wrong issuer/audience or expired/future-dated tokens before any tool runs. Tokens are never passed through to Neon/AI/queues.
- Error messages are redacted before returning to clients.
- SECURITY.md documents the threat model, assets, entry points, mitigations, and test mapping.

## Secrets and rotation
- `BETTER_AUTH_SECRET`: Worker secret. Rotate with `wrangler secret put BETTER_AUTH_SECRET` then redeploy; plan for session invalidation.
- `CONFIRMATION_SECRET`: Worker secret for HMAC confirmation tokens. Rotate with `wrangler secret put CONFIRMATION_SECRET` then redeploy; old confirmations immediately become invalid (expected).
- Never commit secrets, never log them, never return them in tool results.

## Deploy/test checklist (learner runs on Windows)
See the final message for the exact command sequence (Hyperdrive, Neon, D1, auth/secrets, queues, deploy, test, tag).