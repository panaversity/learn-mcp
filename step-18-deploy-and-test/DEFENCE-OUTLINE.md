# Step 18 defence: talking points (not a script)

`SUBMITTING.md` section 10: up to five minutes, your own voice, in your own words. A script written by AI and read aloud doesn't count, so this page only lists **what to show** and **the questions your words should answer**. Practise by explaining each part out loud without looking at it, then record. Delete this file before you commit, or keep it: it is your prep, not the defence.

Before recording: open the code at your `step-18-done` tag, connect production (`https://learn-mcp-step-18.aqma.workers.dev/mcp`) in Claude, and have these files open in tabs.

## 1. It works (under 1 minute)

**Show:** in Claude, "Show me last week's orders" → the orders table widget. Optionally, the GitHub Actions run of `step-18 CI/CD` and `npx wrangler deployments list`.

**Answer in your words:** which server is this (production, not staging)? What are the three environments and why does staging exist?

## 2. One tool end to end: `list_orders` (about 2 minutes)

Follow one call through these stops:

| Stop | File to show | Question to answer |
| --- | --- | --- |
| Input | `src/tools/list-orders.ts:11` (`inputSchema`) | What can the model send? Why is there no company or user field? |
| Annotations | `src/tools/list-orders.ts:118` | Why `readOnlyHint: true`? |
| Token check | `src/index.ts:111` (`requireMcpAuth`) | What does it check on the token (signature, issuer, audience, expiry)? Why does a production token not work on staging? |
| Tenant context | `src/tenant/context.ts:55` (`resolveTenant`) | Where does `orgId` come from? Why is membership re-checked in the database on every request? |
| Query | `src/tools/list-orders.ts:135` → `src/db/tenant.ts:48` (`forTenant`, `set_config`) | Why is the company set per transaction, and why is Hyperdrive caching off? |
| Result | back in `list-orders.ts` | What does the model see: the text summary, the structured content, the widget? Why is it paginated? |

## 3. One tenant-isolation decision (about 1 minute)

Pick **one**:

- **Row-level security.** Show `db/migrations/0006_row_level_security.sql` and `test/tenancy/cross-tenant.test.ts:110`. Say: where the company comes from, what the policy compares, why the app role has no `BYPASSRLS`, and what the test proves.
- **Staging vs production (this step).** Show the `env.staging` block in `wrangler.jsonc` and the "What each environment binds" table in `DEPLOYMENT.md`. Say: what is separate (Neon branch, KV, queues, Durable Objects), what is shared (sign-in), and why a shared sign-in database still doesn't leak business data.

## 4. One change you made (about 1 minute)

Pick something **you** decided, and say what was proposed, what you chose and why. From this step:

- Claude proposed deleting `learn-mcp-auth` to give staging its own sign-in database; you refused and chose to share production's. What did that trade away, and what still keeps the environments apart?
- Your API credit ran out, so you made the eval gate optional. What is the release gate now (your approval plus TEST-PLAN.md on staging), and when would you turn the eval back on?
- Or anything you fixed or changed in an earlier step.

## Checklist before you upload

- [ ] Under five minutes
- [ ] Nothing private on screen (secrets, `.dev.vars`, emails you don't want shown)
- [ ] Link opens without signing in (unlisted YouTube, Loom, or a shared Drive file)
- [ ] Link added to `step-18-deploy-and-test/NOTES.md`
