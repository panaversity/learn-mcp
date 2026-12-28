# Tool set review

Step 17. A review of all 29 tools together, not one at a time: which ones overlap or could be confused, and what to do about each. **You decide every change.** Each row records the decision and why. Until the automated eval and the manual pass have run, the evidence column holds what the code and descriptions show; replace it with the eval results (prompt IDs) once you have them.

A change to a tool's name, description or annotations makes `test/contract/tools.test.ts` fail on its snapshot. That is on purpose: update the snapshot (`npx vitest run test/contract -u`) and re-run `npm run evals` in the same change.

| # | Tools | The overlap | Evidence | Proposal | Your decision |
| --- | --- | --- | --- | --- | --- |
| 1 | `answer_business_question` and `get_sales_summary` | Both answer "top customers", "top products" and "revenue by month": the question set has `top_customers`, `top_products` and `monthly_revenue`, the same numbers the chart shows. | P01, P02 (expected the chart) | Remove those three questions from `answer_business_question` and say in its description "for totals, trends and rankings use get_sales_summary". One tool per answer, and the user gets the chart. || Accepted 4 Dec: done. The three questions are removed and the description points to get_sales_summary. |
| 2 | `generate_sales_report` and `start_sales_report` | Two ways to start the same report Workflow: the first as an MCP Task (step 14), the second with a report ID to poll (step 13). | P27 accepts either | Keep both for now: `start_sales_report` is the fallback for clients without Tasks. Say so in its description ("only if the client can't run tasks"). || Accepted 4 Dec: done. Both kept, and start_sales_report now says to prefer generate_sales_report. |
| 3 | `list_recent_events`, `get_import_status`, `get_report_status` | "What's new?" or "anything finished?" could go to any of them. | P08, P28, P30 | Keep all three; add to `list_recent_events`'s description that it is the one for "what's new / what happened", and that the other two follow one import or report the user names. || Accepted 4 Dec: done. |
| 4 | `create_order`, `open_order_form`, `add_to_draft` with `submit_draft` | Three ways to place an order. | P07, P09, P10 | Keep: they serve different moments (a form to fill in, a complete order in one message, an order built over several messages). Check P09 in each client; if they confuse them, add one line to each description naming the other two and when to use them. || Accepted 4 Dec: keep all three. No change, because P07, P09 and P10 passed. Check P09 in the manual pass. |
| 5 | `describe_schema` and `compare_designs` | Teaching tools from steps 5 and 6. A sales manager rarely needs them, and every extra tool is one more the model can pick by mistake. | P17, P19 | Keep them in the bootcamp server (later steps and the exam drills use them), but mark them clearly as "for the database designer, not for sales questions" in their descriptions. For a real client, remove both. || Accepted 4 Dec: done. Both now start "For the database designer, not for sales questions." |
| 6 | `list_my_companies` | Its name suggests switching company, but there is no switch tool: the company is fixed by the token, chosen when you connect. | P21 | Keep, and make the description say how to switch (disconnect and reconnect, choosing the other company). || Accepted 4 Dec: no change needed. The description already says how to switch. |
| 7 | `update_company_playbook` and `get_current_user` | Not an overlap: asked to change the playbook, the model first calls `get_current_user` to check it is an admin, because the description says "Only company admins may use this". | P18 failed twice (run 1 and the rerun): chose `get_current_user` | Add to the description: "Call it directly: it checks the role itself and returns a clear permission error for members, so there is no need to check the role first." The same sentence would suit `update_company_settings`, `invite_member` and `remove_member` if the manual pass shows the same habit. || Accepted 4 Dec: done. Not fixed yet: in run 3 the model reads get_company_settings first (see below). |

## After the eval

### Automated run, 4 December 2026

`npm run evals` against https://learn-mcp-step-17.aqma.workers.dev with the eval account and claude-opus-5-5. Results: `results/2026-12-04-automated-run1.md` (the full run) and `results/2026-12-04-automated-run2-rerun.md` (the three misses again, after fixing the question set). It cost about $1.94, mostly the live part.

- **Choice only, run 1:** 28 of 30 right tool, 27 of 30 right tool and arguments.
- **Live through the MCP connector:** 11 of 11 read-only prompts chose the right tool and ran without error against the real server.
- **The three misses:**
  - **P17 was a bug in the question set,** not the tool: it expected `comparison: "monthly"`, which isn't one of `compare_designs`' options (`customer_cities`, `product_catalog`, `revenue_by_category`). Prompt and expectation now ask for revenue by category. Rerun: pass.
  - **P13 ("Submit it") chose `view_draft`.** `submit_draft`'s description says to show the draft first if the user hasn't seen it, and in a one-message eval they haven't, so the model did what the description asks. `view_draft` is now an accepted first choice (`also_ok`). Rerun: pass. The manual pass, where the draft was shown earlier in the chat, checks that it then submits.
  - **P18 (playbook) chose `get_current_user`** in both runs: the model checks its role before an admin-only change. That is a description issue: see row 7.
- **Evidence for rows 1 to 6:** every prompt they name passed (P01, P02, P07, P08, P09, P10, P19, P21, P27, P28, P30), so the eval shows no confusion today. Rows 1 to 6 are clean-ups to decide on their merits, not fixes for failures.

### Manual pass

(Add the results from `manual-pass.md`.)

### Changes made, 4 December 2026

All seven proposals were accepted.
- Row 1 changes code: `src/sales/questions.ts` loses `monthly_revenue`, `top_products` and `top_customers`. `answer_business_question` now has seven questions and sends totals, trends and rankings to `get_sales_summary`. `test/sales.test.ts` and `test/stateless.test.ts` were updated to match, and a removed question now returns a schema error.
- Rows 2, 3, 5 and 7 change only descriptions. Row 4 needed no change, and row 6 was already in place.
- Contract snapshot updated with `npx vitest run test/contract -u`, and the change was reviewed. Typecheck, the architecture check and all 355 tests pass. Redeployed as version f24989b3.

**Run 3, after the changes** (`results/2026-12-04-automated-run3-after-changes.md`, about $1.95):
- Choice only: 29 of 30 right tool and arguments.
- Live: 11 of 11.
- Still open: **P18**. The model no longer checks its role. It now calls `get_company_settings` first, apparently to read the current sign-off steps before replacing the list (`signoff_steps` replaces the whole list). But the playbook isn't in the settings; the company-playbook skill shows it, and a choice-only eval can't read a skill.
  - Proposal: add to `update_company_playbook`'s description that "the current playbook is in the company-playbook skill, not in get_company_settings".
  - Then check P18 in the manual pass, where the skill is loaded, before spending on another run.
