# Submission runbook, steps 1 to 21

Use this with `AUDIT.md`. For each step: run the commands, run the testing prompts in Claude and
ChatGPT, save the two screenshots, write your reflection, then commit. Work in the order below.

Run commands in PowerShell **one line at a time**. Do not use `&&`.

Your server URL for step NN is: `https://learn-mcp-step-NN.maryamfaizan-mcp.workers.dev/mcp`
(replace the subdomain if your deployed URL differs; check with `npx wrangler deploy` output).

## Common commands (run for every step)

```bash
cd step-NN-<name>
```
```bash
npm install
```
```bash
npx tsc --noEmit
```
```bash
npm test
```
```bash
npx wrangler deploy
```
Health check. Expect `401`:
```bash
curl -s -o /dev/null -w "%{http_code}\n" https://learn-mcp-step-NN.maryamfaizan-mcp.workers.dev/mcp
```

## Files to add for every step

1. `claude.png`: the step working in Claude. Show the tool result or widget. Crop out email addresses and other chats.
2. `chatgpt.png`: the same in ChatGPT developer mode.
3. In `NOTES.md`, at the top: the live URL line, and the three reflection lines you write yourself (see the scaffold added at the end of each NOTES file).

Save the images into the step folder, then:
```bash
git add step-NN-<name>/claude.png step-NN-<name>/chatgpt.png step-NN-<name>/NOTES.md
```
```bash
git commit -m "step-NN: add client screenshots and reflection"
```
After that, the tag already exists. If you change code, add a new version tag instead (see SUBMITTING.md section 6).

---

## Step 1: hello-world
- Worker: `learn-mcp-step-01`. Tools: `greet`, `get_time`.
- **Claude prompt:** "Greet Maryam using the greet tool." Then: "What time is it now? Use get_time."
- **ChatGPT prompt:** same two prompts.
- **Pass:** each tool returns its text result in both clients.

## Step 2: tool-design
- Worker: `learn-mcp-step-02`. Tools: `create_note`, `list_notes`, `get_note`, `delete_note`.
- **Prompts:** "Create a note titled 'Test one' with body 'hello'." Then "List my notes." Then "Get the note you just created."
- **Pass:** the note appears in list, and get returns its body.

## Step 3: resources-and-prompts
- Worker: `learn-mcp-step-03`. Same tools as step 2, plus resources and prompts.
- **Prompts:** the step 2 prompts. Then: "Attach the note as a resource and summarise it."
- **Known gap:** resource attachment was not found in either client. Write this in `NOTES.md` under "Known gaps" if it still doesn't work. Don't claim it works.

## Step 4: auth
- Worker: `learn-mcp-step-04`. Tools: `create_note`, `list_notes`, `get_note`, `delete_note`, `list_company_members`.
- **Sign-in:** connect the connector and sign in with account A (Better Auth sign-in page).
- **Prompts:** "Create a note titled 'A-secret'." Then "List my notes."
- **Isolation check (required for the defence):** sign in as account B in a second browser profile. Ask "List my notes." B must **not** see 'A-secret'.
- **Defence:** record it. See the defence checklist at the end of this file.

## Step 5: relational-databases
- Worker: `learn-mcp-step-05`. Tools: `describe_schema`, `list_company_members`, `answer_business_question`, `compare_designs`, `submit`.
- **Prompts:** "Describe the database schema." Then "What's our monthly revenue?"
- **Pass:** schema lists tables. Revenue returns a number.

## Step 6: neon-production
- Worker: `learn-mcp-step-06`. Already verified today. Screenshots already exist in `step-06-neon-production/screenshots/`. Rename them to `claude.png` and `chatgpt.png` in the step folder:
```bash
Copy-Item step-06-neon-production\screenshots\claude-schema-and-revenue.png step-06-neon-production\claude.png
```
```bash
Copy-Item step-06-neon-production\screenshots\chatgpt-schema-and-revenue.png step-06-neon-production\chatgpt.png
```
- **Prompts:** "Describe the database schema." "What's our monthly revenue?" "List orders, first page."
- **Known issue:** the Hyperdrive id in `wrangler.jsonc` must match your live config. If the server errors with "Hyperdrive config deleted", tell me.

## Step 7: multi-tenancy
- **Not deployed.** Blocked on Neon branch and Hyperdrive slots. Do not submit this step until it is deployed and passes.
- When unblocked: deploy, then test with two companies (account A and B) in both clients. Company B must not see company A's orders or members.

## Step 8: semantic-search-pgvector
- Worker: `learn-mcp-step-08`. Tools: `search_sales_policy`, `find_products`, `add_policy_document`, `answer_business_question`.
- **Prompts:** "What is our return policy for international orders?" (expect a cited answer). "Find products for a coffee mug." (may show a gap; say so in NOTES).
- **Defence required.** See checklist.

## Step 9: generative-ui-mcp-apps
- Worker: `learn-mcp-step-09`. Widgets: `list_orders` (table), `get_sales_summary` (chart), `new_order_form` (form).
- **Prompts:** "Show me this quarter's orders." "Break down revenue by month." "I want to place a new order."
- **Pass:** each shows an interactive widget, not just JSON.

## Step 10: skills-over-mcp
- Worker: `learn-mcp-step-10`. Skill: monthly sales review, plus per-company skills.
- **Prompts:** "Run the monthly sales review." "Which skills can I use?"
- **Defence required.**

## Step 11: durable-objects
- Worker: `learn-mcp-step-11`. Tools: `add_to_draft`, `view_draft`, `submit_draft`, `clear_draft`.
- **Prompts:** "Add two Widgets to my draft order." "View my draft." "Clear my draft."
- **Pass:** the draft persists across messages in one conversation.

## Step 12: queues
- Worker: `learn-mcp-step-12`. Tools: `bulk_import_orders`, `get_import_status`.
- **Prompts:** "Import these orders:" paste a 3-row CSV with one bad row. Then "What's the import status?"
- **Pass:** the status shows good rows imported and the bad row reported.

## Step 13: cloudflare-workflows
- Worker: `learn-mcp-step-13`. Tools: `start_sales_report`, `get_report_status`, `approve_report`.
- **Prompts:** "Start the 2026 sales report." "What's the report status?" (should wait for approval). "Approve the report." Then check status again.
- **Pass:** the workflow pauses for approval, then completes.

## Step 14: tasks
- Worker: `learn-mcp-step-14`. Same tools as 13, run as a long task.
- **Prompts:** same as step 13. Ask the client to show task status while it runs.

## Step 15: events
- Worker: `learn-mcp-step-15`. Tools: `subscribe_events`, `list_recent_events`, `create_order`.
- **Prompts:** "Subscribe me to order events." "Create an order for 2 units." "List recent events." Expect an `order.created` event.
- **Defence required.**

## Step 16: security-hardening
- Worker: `learn-mcp-step-16`. Tools: `remove_member`, `invite_member`.
- **Prompts:** "Remove member test@example.com." Claude should show a confirmation form. In ChatGPT (no form), repeat the call with `confirmed: true` as the fallback.
- **Pass:** a removal is never silent. The confirmation is required.

## Step 17: testing-and-observability
- Worker: `learn-mcp-step-17`.
```bash
npm test
```
```bash
npm run evals
```
- The eval needs an Anthropic API key. If you don't have one, write "evals not run, no API key" in NOTES. Don't claim a pass.
- **Pass:** tests pass. Record the numbers.

## Step 18: deploy-and-test
- Staging: `learn-mcp-step-18-staging`. Production is code-only (see NOTES).
```bash
npx wrangler deploy --env staging
```
- Run `CROSS_CLIENT_TEST_PLAN.md` in Claude and ChatGPT. Fill its "Known differences" table.
- **Currently blocked:** staging Hyperdrive configs are missing. Tell me before you change them.
- **Defence required.**

## Step 19: generative-ui-dashboard
- Worker: `learn-mcp-step-19`. Tools: `get_dashboard_overview` (KPI card), `list_orders` (table), `get_sales_summary` (chart).
- **Prompts:** "Give me a quick snapshot of how we're doing." "Show me this quarter's orders." "Break down revenue by product."
- **Pass:** the KPI card renders. ChatGPT result still needed; record it.

## Step 20: billing-and-distribution
- Worker: `learn-mcp-step-20`. Tools: `get_my_plan`, `upgrade_plan`.
- **Prompts:** "What plan am I on?" "Upgrade me to Pro." Then open the Checkout link (Stripe test mode, card `4242 4242 4242 4242`).
- **Pass:** the Checkout link opens. The plan changes after payment.

## Step 21: capstone-mcp-app (Stockroom)
- Worker: `learn-mcp-step-21`.
- **Prompts:**
  - "Give me a quick snapshot of the stockroom." (KPI card)
  - "List our products." (table)
  - "What's running low?" 
  - "What does our supplier's return policy say?" (cited answer)
  - "Approve purchase order 1." (confirmation, then stock moves)
  - "Upgrade our plan to Team." (Checkout)
- **Required:** 3+ screenshots per client. Name them `claude.png`, `claude-2.png`, `claude-3.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`.
- **Also required:** CLIENT.md acceptance tests run by a real person (not Claude); required-reading paragraph in NOTES (after reading https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/ and the three pages after it); defence (up to 10 minutes).

---

## Defence checklist (steps 4, 8, 10, 15, 18, 21)

Record a short video of yourself, your voice, with the code open. Up to 5 minutes (10 for the capstone). Upload as unlisted YouTube and put the link in `NOTES.md`.

1. **It works:** show the step running in Claude or ChatGPT, under one minute.
2. **One tool, end to end:** open the code at your tag. Follow one tool from its input schema, through auth and tenant context, to the data it reads or writes, and back to what the model sees.
3. **One tenant-isolation decision:** where the company comes from (never tool input), what stops another company's data returning, and which test proves it.
4. **One change you made:** something Claude proposed that you changed, refused or fixed, and why.

Write these in your own words. Do not read a script written by AI.

## Reflection scaffold (write it yourself)

Added to the end of each `NOTES.md`:
- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:

Write the answers yourself. Claude can review them afterwards.
