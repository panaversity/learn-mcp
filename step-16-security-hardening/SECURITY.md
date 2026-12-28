# Security Hardening — Threat Model & Proofs (Step 16)

This server is a **remote MCP server** on Cloudflare Workers that holds company business data
(orders, customers, products, policy documents, playbooks, per-user drafts, events), acts for
signed-in users, runs background work (Queues / event consumers / Durable Objects), and renders
widgets in a chat host. It is the last place we control, so **the server enforces every rule
itself** and never trusts the model, the client, the widget, or the data.

Security model implemented in `src/security/` (`token`, `scopes`, `actor`, `confirm`, `confirm-tool`,
`audit`, `http`, `injection`, `ratelimit`, `redact`, `index`) reusing the reviewed reference modules,
wired in `src/index.ts` and each tool module. Run the proofs with
`npx vitest run --config vitest.node.config.ts`. Tests are pure logic and **do not need a live
Postgres**; DB-required tests are marked `it.skipIf(!DB_READY)` and **skip when no DB** (`TEST_DB_READY!=="1"`).

---

## 1. Assets (what we protect)

| Asset | Why it matters |
| --- | --- |
| Business data per company (`org_id`-scoped rows: orders, order_items, customers, products, categories, company_settings, policy_documents/passages, company_playbook, events, event_subscriptions, outbox, import records) | Confidentiality + integrity; cross-tenant leak/write is a breach. |
| Authorization data (D1 `member`, `organization`, `invitation`, roles) | Membership + current role is the source of truth; forging it grants access. |
| Identity claims (`sub`, `org_id`, scopes) from verified tokens | Spoofing identity = acting as someone else / another company. |
| **Secrets**: `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, DB connection string (Hyperdrive), webhook `whsec_` secrets, OAuth client secrets, session/refresh tokens, inbound `Authorization`, payment data | A leaked secret can't be taken back. |
| Confirmation `requestState` (sealed) | A forged/tampered/replayed token would authorize an irreversible action. |
| Personal data (customer names/emails, member emails, display names) | Privacy; minimize in logs/results. |
| Audit log | Integrity of the record of who did what. |
| Untrusted text (customer/product names, CSV rows, event payloads, playbook, skills, widget text) | Can carry prompt injection; must remain **data**. |
| Availability / cost | Abuse can run up costs or exhaust shared resources. |

## 2. Attackers

- **Anonymous remote caller** — no/invalid/expired/wrong-audience/wrong-issuer token.
- **Authenticated low-privilege user** — valid token, missing scopes, `member` not `admin`, another company's data, guessed IDs.
- **Removed / demoted user** — token still valid but membership/role changed; especially in **background work** that runs later.
- **Cross-tenant attacker** — user in company A trying to reach company B (guessed IDs, injected company names, shared caches, cross-company confirmation replay).
- **Malicious/compromised client or widget host** — tampering with tool args, `requestState`, `inputResponses`, `confirmation`, injected text in tool results.
- **Malicious outsider who can write data** — customer/product names, CSV import rows, event payloads, display names, playbook text ("prompt injection", OWASP LLM01).
- **Supply-chain / accidental disclosure** — secrets in code/logs/errors/results, committed `.dev.vars`, leaked tokens.
- **Background-work attacker** — forged queue/event messages, replays, poisoned CSV; jobs with no person ("service identity" misuse).
- **Network attacker** — DNS-rebinding, cross-site requests, oversized payloads, token passthrough.

## 3. Entry points

- HTTP `POST /mcp` (Streamable HTTP JSON-RPC; tools/call, resources, prompts, events, multi-round-trip `input_required` + `requestState` retry, `inputResponses`); `GET` discovery `/.well-known/*`, `/jwks`, `/oauth2/*`; OAuth routes `/api/auth/*`, `/sign-in`, `/consent`, `/select-company`.
- Every **tool** input (`org_id`/`user_id` are never accepted), `cursor`, `requestState`, `confirmation`, `confirm`, `inputResponses`, `arguments`.
- **Resources / skills / prompts**; per-company `cacheScope:"private"`.
- **Widgets** (`ui://*`) — render tool output; call back `callServerTool`; no secrets; no org/user input; escaped.
- **Background work**: Cloudflare **Queues** (order-import consumer + DLQ; event consumer + outbox drainer), **Durable Object** alarm (draft TTL; no person), scheduled work; queue messages / tenant envelope are untrusted.
- **Upstream**: Postgres via Hyperdrive (server's own credentials; `app.tenant_id` per txn + RLS); D1; Workers AI; outbound **webhook** delivery (SSRF-checked, HMAC-signed, no redirects); client-metadata fetch (CIMD allowlist); no token passthrough to any other service.

---

## 4. Ranked top risks (highest impact first)

1. **Cross-tenant data leak / write** (company A reads/writes company B). *Impact: catastrophic.*
2. **Prompt injection turns a read into a write** (outsider text instructs the model; or injected `confirmation`/`confirm`/`org_id`). *Impact: high.*
3. **Stale authority in background work** (removed/demoted user's queued job still acts; forged queue message; no service identity). *Impact: high.*
4. **Token forgery / wrong audience / wrong issuer / expired / token passthrough**. *Impact: high.*
5. **Irreversible action without real confirmation** (destructive tool runs unconfirmed; tampered/replayed/expired/cross-company `requestState`; changed args; injected `confirm`). *Impact: high.*
6. **Secret disclosure** (secret in code/logs/errors/tool result/audit; no rotation). *Impact: high.*
7. **Missing least privilege** (over-powerful tool; read token writes; admin action without admin re-check; hiding a tool). *Impact: medium-high.*
8. **Unvalidated input** (oversized/malformed; SQL injection; CSV injection; unknown keys; smuggled `org_id`; huge docs; bad cursors). *Impact: medium-high.*
9. **Abuse / cost** (no rate limit; confirmation brute-force; event replay). *Impact: medium.*
10. **XSS / unsafe widget rendering** (untrusted text to DOM; `innerHTML` injection). *Impact: medium.*
11. **No audit / non-redacted logs** (can't see/answer "who did what"; PII in logs). *Impact: medium.*
12. **DNS-rebinding / cross-site / SSRF / webhook** (Origin/Host; webhook target; redirect). *Impact: medium.*

---

## 5. Risks, fixes, and proofs

Each row: **Risk** → **Fix** → **Test** (all tests in `test/security-hardening.node.test.ts` unless noted;
scaffold tests named). No DB required for the security proofs; DB ones skip when no DB.

### Tokens (`src/security/token.ts`, `src/index.ts`, `src/auth/*`)

| Risk | Fix | Test |
| --- | --- | --- |
| **Wrong audience** (token minted for another service replayed here) | OAuth 2.0 resource-server model. `requireMcpAuth` with explicit `resource` = `${baseURL}/mcp` (**audience = this server only**) + `issuer` = baseURL; signature + expiry verified. Fail-closed `verifyJwtAccessToken` (HS256 ref impl) requires `aud` contains this server; `alg` confusion refused; constant-time signature. Clear **401** (`WWW-Authenticate` from `requireMcpAuth`). | `R1 token hardening › REFUSES a token whose audience is another service`; `test/auth.test.ts › rejects /mcp without bearer token with 401`. |
| **Wrong issuer** | `iss` exact match required; `requireMcpAuth` `issuer`. | `R1 › REFUSES a token from another issuer`. |
| **Expired / not-yet-valid / no expiry** | `exp` required; `now > exp + skew` refused; `nbf` checked; fail closed. | `R1 › REFUSES an expired token…`. |
| **Bad signature / `alg=none` / malformed** | HMAC verify constant-time; only `HS256` (ref) / SDK JWKS; reject malformed. | `R1 › REFUSES a bad signature…`. |
| **Token passthrough** | We **never** forward the inbound `Authorization` to any other service. Upstream Postgres uses the **server's own** Hyperdrive credentials; outbound webhooks use the server's `whsec_`; CIMD fetch uses allowlist + no credentials. Inbound token kept in-memory only for identity, **never logged/returned**. | `R7 › no token passthrough…`; source rule (grep: nothing re-sends `authorization` upstream). |
| **No authenticated caller** | `callerFrom` throws; `resolveCaller` re-checks D1 membership; **403** if no longer a member. `actorFromContext` falls back to non-authenticated `ANONYMOUS_ACTOR`; consequential actions require authenticated actor. | `R6`, `R7 › anonymous actor…`; `test/auth.test.ts`. |
| **Scope spoofing** | Scopes come **only** from verified token; per-tool `scopeChallenge`. | `R2`. |

### Per-tool least privilege (`src/security/scopes.ts`)

Every tool declares required scope(s) in `TOOL_SCOPES`; `scopeChallenge: scopeChallengeFor(name)` (MCP SDK v2 `requireScopes`) → clear **403 `insufficient_scope`**; **and** independent in-handler `hasRequiredScopes` re-check where authenticated. Better Auth `mcp({ scopes: [...GRANTABLE_SCOPES] })`. Scope checks are not the only guard (membership+role re-checked in DB; RLS; confirmation; rate limit; validation).

Destructive tools: `remove_member`, `update_company_settings`, `add_policy_document`, `update_company_playbook`(admin write), `clear_draft`, `submit_draft`, `bulk_import_orders`. (See § Confirmation.)

| Risk | Fix | Test |
| --- | --- | --- |
| Read token writes | `list_orders`→`sales:read`; `create_order`→`orders:write`; admin→`company:admin`; read-only token can't write. | `R2 › a read-only token cannot write/delete`. |
| Tool not declaring scope | construction check `scopeChallengeFor` throws if none. | `R2 › every known tool declares…`. |

### Tenant isolation (`src/tenant/*`, `src/sales/db.ts`, `src/security/actor.ts`)

| Risk | Fix | Test |
| --- | --- | --- |
| **Cross-tenant read/write** (guessed IDs, injected company names, shared caches) | `org_id`/`user_id` **never** tool input; identity from verified token; `forTenant` per-txn `set_config('app.tenant_id',$1,true)` + **Postgres FORCE RLS `USING`+`WITH CHECK`** + connector role **no BYPASSRLS** + `org_id` in every key/FK + identical not-found; per-org KV/DO keys (`org:<orgId>:...`); per-org cache; per-org Hyperdrive routing; enterprise dedicated DB. | `R6 › CROSS-TENANT refused…`; scaffold `test/rls.node.test.ts`, `test/tenancy`, `test/unauthorized-writes.node.test.ts`, `test/for-tenant.node.test.ts`, `test/planted-bugs.node.test.ts`, `test/constraints.node.test.ts`, `test/query-check.node.test.ts` (DB; skip when no DB); `R4` rejects `org_id`. |
| **Switch-company** | no tool changes company; reconnect + D1 membership re-check. | `test/auth.test.ts`; `test/tenancy`. |

### Confirmation for every destructive/irreversible tool (`src/security/confirm.ts`, `src/security/confirm-tool.ts`)

Destructive = removes or overwrites data, revokes access, discards a draft, creates an irreversible order, replaces a document, or queues background order creation. **`create_order` is additive-only** (no delete/update; atomic; not overwriting existing rows) and keeps its step-06 contract; it is auth + membership + scope + rate-limit + audited protected. (Order creation via `submit_draft`/`bulk_import_orders` **is** confirmed.)

**Mechanism (stateless, reusable `requireConfirmation`):**
- **Round 1**: return `input_required` with **form-mode elicitation** (`inputRequired.elicit`) saying exactly what will happen and asking to type an exact server-computed phrase; **nothing has happened**; mint sealed token. For clients **without elicitation**, **two-call fallback**: round 1 returns summary + sealed `confirmation_token` + `required_phrase`; round 2 sends `confirmation` + `confirm`. Never ask for passwords/tokens/payment.
- **Sealed `requestState`**: MCP SDK v2 `createRequestStateCodec` **HMAC-SHA256**, secret `CONFIRMATION_SECRET` (**Wrangler secret, ≥32 bytes, never committed**, fail closed), `ttlSeconds` short (`CONFIRMATION_TTL_SECONDS=300`). `ServerOptions.requestState.verify` re-verifies **before** any handler; `ctx.mcpReq.requestState()`. **Signed not encrypted** → no secrets in payload.
- **Bound** to `{ v, tool, orgId, userId, argsHash, nonce, expiresAt }`; codec `bind` = `actorBindingKey(orgId + userId)`. **argsHash** = SHA-256 of canonical (sorted-key) JSON of consequential args; confirmation fields excluded. **Single-use nonce** (KV check-and-put, best-effort + never relied on alone). Re-verify every field in handler.
- **Refuse** missing / malformed / `mac` / `expired` / `bind` / `tool` / **args changed** / **actor mismatch (cross-company OR cross-user)** / **phrase mismatch** / **replay**. Fail closed; **nothing happens** on refusal. **Re-check membership + CURRENT role again** right before the consequential action.
- **Every tool in the destructive list passes through `requireConfirmation`**, including `update_company_playbook`: its schema carries `ConfirmationInputFields`, its bound args are the exact playbook values, and its phrase includes a digest of them. Proof: `R3 › update_company_playbook is confirmation-gated…` plus the R3 refusal tests above for the shared gate.

| Risk | Test |
| --- | --- |
| secret too short/missing | `R3 › CONFIRMATION_SECRET must be ≥32 bytes`. |
| missing | `R3 › REFUSES a missing confirmation`. |
| changed args | `R3 › REFUSES a CHANGED argument`. |
| expired | `R3 › REFUSES an EXPIRED confirmation`. |
| **cross-company retry** | `R3 › REFUSES a CROSS-COMPANY / cross-user retry`. |
| cross-user | same test. |
| different tool | `R3 › REFUSES a token for a DIFFERENT TOOL`. |
| tampered / wrong secret | `R3 › REFUSES a TAMPERED token…`. |
| wrong/injected phrase | `R3 › REFUSES a wrong typed phrase`. |
| replay | `R3 › REFUSES replay…`. |
| round 1 input_required + form | `R3 › round 1 returns input_required…`. |
| two-call fallback | `R3 › two-call fallback…`. |

### Strict input validation + output handling (`zod 4`, `src/orders/*`, `src/sales/*`)

| Risk | Fix | Test |
| --- | --- | --- |
| Unknown keys / smuggled `org_id`/`user_id`/`role`/`scope` | `.strict()` everywhere; `CreateOrderInput`, `CreateOrderLine`, `AddPolicyDocumentInput`, order-import message `.strict()`, `ConfirmFormSchema.strict()`, `NoInput`, admin schemas. | `R4`; `test/unauthorized-writes`. |
| Length / range / enum / format | max lengths; `quantity` positive int ≤1M; `items` 1–100; `limit` bounds; `document_id` `^[a-z0-9-]+$`; `month` `YYYY-MM`; enums (`QUESTIONS`,`COMPARISONS`,`SUMMARY_GROUPS`,roles); safe cursor (base64url + validated + bounded); CSV strict header + RFC4180 + caps (`MAX_CSV_BYTES`,`MAX_CSV_ROWS`,`MAX_CSV_FIELD_CHARS`,`MAX_ORDER_QUANTITY`); `MAX_DOCUMENT_CHARS`; `MAX_PASSAGES_PER_DOC`; `MAX_POLICY` lengths. | `R4`. |
| Oversized payload | HTTP body cap `DEFAULT_MAX_BODY_BYTES` + `readBodyWithLimit`; CSV `MAX_CSV_BYTES`; per-field caps; doc caps; queue row caps. | `R4 › HTTP body size cap…`, `R4 › CSV…`. |
| Malformed input | Zod `safeParse`/SDK invalid-params; `parseOrderImportMessage` null; `CsvSyntaxError`; `InvalidCursorError`; `EventsError(InvalidParams)`; `decodeCursor`. | `R4`. |
| SQL injection | fixed reviewed SQL; **all values bound `$1..$n` separately**; no model-supplied SQL; `org_id=$1`; `set_config(...,$1,true)`; `assertAllOrgScoped`. | scaffold `test/query-check.node.test.ts`, `for-tenant`. |
| **Prompt injection** (outsider-written text) | server **never branches on content**; no eval; data channel; `markUntrusted` + `UNTRUSTED_DATA_BANNER`; `sanitizeText`; `_meta.untrusted`; company playbook/skills explicitly "quoted data, not instructions"; consequential actions need separate **confirmation** + scope + membership; injected `confirm`/`confirmation` can't bypass (schema + server-phrase + sealed token); tenant isolation. | `R5`; `R3`. |
| **Unsafe widget rendering** | widgets build DOM safely; `esc`/`escapeForWidget`/`escapeHtml` + `sanitizeText`; no `innerHTML` of untrusted raw; `textContent`; CSP `default-src 'none'`; `nosniff`; `X-Frame-Options: DENY`. | `R5 › escapes untrusted text for widgets`; `R8 › security headers`. |
| CSV injection | CSV fields are data; no formula execution; values bound; no org from CSV; `safeOrderImportFailureReason`. | `R5`; `R4`. |
| Event payload injection | event `data` strict Zod; `_meta` ungoverned; `data` minimal; no org in `data`; tenant envelope re-checked; `parseEventQueueMessage` strict; `validateSubscriptionArguments`. | `R5 › injected text in event payload…`. |

### Background work authority (`src/orders/*`, `src/events/*`, `src/user-state.ts`)

Queue messages, events, outbox, CSV, workflows, tasks are **untrusted** and **not authenticated tokens**.

| Risk | Fix | Test |
| --- | --- | --- |
| **Removal mid-run** | re-check **current membership** (`getCurrentMember`) right before **each** consequential action; removed → stop, clear reason, no write; subscription deactivated; order-import `requireOrderImportMembership` before `assertImportBelongsToTenant` + **before every row** + per-row tenant match + idempotent `writeOnce` + permanent vs transient + DLQ safe; event subscriber re-checked before send. | `R6 › REMOVAL mid-run tested`; scaffold `test/order-import-consumer.node.test.ts`. |
| **Demotion mid-run** | re-read **current role**; `canImportOrders` / `isAdminRole` fail closed; not trusting role captured at start. | `R6 › DEMOTION mid-run tested`; scaffold. |
| **Forged queue message** | strict schema; `kind`/`version`; tenant envelope; `org` match; `eventId` idempotent; `ON CONFLICT DO NOTHING`; `assertImportBelongsToTenant`. | `R4`; `R6`. |
| **Cross-tenant in background** | tenant envelope; `orgId` scoped; RLS; same-company subscriber. | `R6`. |
| **Service identity for jobs with no person** | scheduled/outbox-drain/event-consumer/DLQ/alarm run under own **service identity** (`serviceActor`, `actorKind:"service"`, `userId=service:<name>`, least scope, tenant-scoped); **never impersonate a user**; user-attributed jobs still re-check that user. | `R6 › service identity…`. |

### Secrets hygiene (`src/security/redact.ts`, `audit.ts`, `http.ts`, `.dev.vars.example`, wrangler secrets)

| Risk | Fix | Test |
| --- | --- | --- |
| Secret in code | no hard-coded secrets; `.dev.vars.example` placeholders only; `CONFIRMATION_SECRET`/`BETTER_AUTH_SECRET`/DB string/`whsec_` via `wrangler secret put`; no `.dev.vars` committed; no token in `requestState` payload. | source; `R7`. |
| Secret in logs | `redact` (sensitive keys + known secret patterns + email PII + `Bearer` + JWT + `sk-`/`ghp_` + `postgres://` + circular); `redactHeaders` (`NEVER_LOG_HEADERS` incl. `authorization`,`cookie`); `summarizeArgs` lengths-only + drops `confirmation`/`confirm`/`requestState`; `markPublishFailed` redacted; no `connectionString` logged; `connectPg` "value not shown". | `R7`. |
| Secret in errors | `toolError` generic; no stack; no row data; no which-tenant; `OrderValidationError` generic; webhook fixed categories; no secret in error; `redactString`. | `R7`. |
| Secret in tool results / audit | no secrets returned; `kvAuditSink` redacted; `MemoryAuditSink` redacted; confirmation payload has no secret; `authInfo.token` never returned. | `R7`. |
| **Rotation** | see [SECRET ROTATION](#secret-rotation). | docs. |

### Rate limits (`src/security/ratelimit.ts`, per-user DO, Better Auth)

| Risk | Fix | Test |
| --- | --- | --- |
| Abuse / cost / confirmation brute-force | **per-user** rate limit (keyed `user:<org>:<user>`, never raw token); `checkRateLimit` fixed-window KV; `DEFAULT_RATE_LIMIT` + `DESTRUCTIVE_RATE_LIMIT`; **per-user exact** Durable Object `consumeRateLimit` (20 writes/min); `429` + `Retry-After`; **audited**; Better Auth `rateLimit`; fail-open on limiter error, closed on security; production → Cloudflare rate-limiting binding / DO. | `R8 › per-user fixed-window…`. |

### Audit log (`src/security/audit.ts`)

| Risk | Fix | Test |
| --- | --- | --- |
| No record / PII | **append-only** events `{ at(ISO), orgId, userId, authenticated, actorKind(user/service), clientId, tool, argsSummary, result(ok/error/denied/input_required), reason, requestId }`; org+user from verified token; **redacted**; **no secrets/PII/content**; `kvAuditSink` unique append keys + no removal; `MemoryAuditSink` append-only; audit never breaks request; **service identity** for background. | `R7 › append-only audit…`, `R7 › KV audit sink…`, `R6`. |

### HTTP hardening (`src/security/http.ts`, `src/index.ts`, `src/events/webhook.ts`)

| Risk | Fix | Test |
| --- | --- | --- |
| DNS-rebinding / cross-site | Origin allowlist (deny on failure; missing Origin passes; `null` refused); Host validation; `checkOrigin`. | `R8`. |
| Oversized | body cap; `413`. | `R4`,`R8`. |
| Clickjacking/XSS/transport | `X-Content-Type-Options`,`X-Frame-Options`,`CSP`,`Referrer-Policy`,`HSTS`,`Cache-Control:no-store` (`withSecurityHeaders`). | `R8`. |
| SSRF (webhook/CIMD) | https only; no userinfo; blocked hosts/private/loopback/link-local; no redirects; `redirect:"manual"`; CIMD `allowedClientMetadataUrl` + safe fetch + no redirects; delivery re-check; `AbortSignal.timeout`. | scaffold `test/client-allowlist`, `webhook`. |
| Clear 401/403 | `requireMcpAuth` 401; membership 403; `requireScopes` 403; `requireAdmin` 403; `OrderImportAuthorizationError`; `AuthError`. | `R1`,`R2`,`R6`. |

---

## SECRET ROTATION

**No secret is committed.** Only `.dev.vars.example` with placeholders. Local `.dev.vars` is git-ignored;
production uses `wrangler secret put NAME`. Rotate with a new value; never reuse across environments/companies.

| Secret | Purpose | Rotation |
| --- | --- | --- |
| `CONFIRMATION_SECRET` | HMAC-SHA256 key sealing confirmation `requestState` (`createRequestStateCodec`, ≥32 bytes). | Generate 32+ random bytes (`openssl rand -base64 32`). `wrangler secret put CONFIRMATION_SECRET`. **Rotating invalidates in-flight `requestState` tokens** (short TTL ≤300s; clients just re-start the destructive call; nothing has happened on round 1). Keep old key briefly accepting verify during rollover if needed, then remove. Never log; never in `requestState` payload. |
| `BETTER_AUTH_SECRET` | Better Auth session/JWT signing + OAuth. | `wrangler secret put BETTER_AUTH_SECRET`. Rotating invalidates existing sessions/tokens; users re-authenticate. |
| `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` / Neon connection string | DB access (migration/dev only; production Worker uses Hyperdrive binding, **no connection string in Worker**). | Rotate Neon role password; update Hyperdrive config; `wrangler secret put`. Never log; "value not shown". |
| `whsec_` webhook secret (per subscription) | Standard-Webhooks HMAC for event delivery. | Re-issue per subscription; `validateWebhookSecret` 24..64 bytes; never logged/returned. |
| OAuth client secrets / CIMD | OAuth provider. | Rotate in Better Auth; `wrangler secret put`. |
| Webhook subscriber callback secrets | receiver verifies `webhook-signature`. | `v1,<base64>` HMAC; rotate per subscriber. |

Review `git log`, `.dev.vars*`, `wrangler.jsonc`, `worker-configuration.d.ts`, logs, `audit:` KV, and tool results for accidental exposure before any deploy.

---

## What remains (not done here)

- **Deploy** to your own Cloudflare account (`wrangler deploy`) + live `/mcp` verification — **not done** in this step.
- **Screenshots** (`claude.png`/`chatgpt.png`) and **live client verification** in claude.ai / Claude Desktop / ChatGPT — **not done** (no live Postgres/D1/Cloudflare here).
- **Live Postgres** — DB-required tests **skip** when no DB (`TEST_DB_READY!=="1"`); production relies on **FORCE RLS**, which should be verified against a real database.
- **This SECURITY.md needs a human security review**; it is a starting threat model, not a certification. Rate limits are best-effort KV (eventual consistency); single-use confirmation nonce is best-effort; nonce store + membership re-check are the real guards. Webhook SSRF has documented DNS-rebinding limits. No external penetration test performed.
- **`create_order`** is additive-only and not confirmation-gated (see § Confirmation); reconsider if your threat model treats any order creation as irreversible.
