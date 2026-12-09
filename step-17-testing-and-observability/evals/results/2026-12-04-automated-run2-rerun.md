# Automated eval, 2026-12-04

Server: https://learn-mcp-step-17.aqma.workers.dev. Model: claude-opus-5-5. Tools listed: 29.

## Part 1: choice only (2/3 right tool, 2/3 right tool and arguments)

| ID | Prompt | Expected | Chosen | Tool | Args | Widget | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P13 | OK, the draft is complete. Submit it. | submit_draft | view_draft | pass | pass | none |  |
| P17 | Compare the spreadsheet design with our database design for revenue by category. Do they g | compare_designs | compare_designs | pass | pass | none |  |
| P18 | Add to our sales playbook: any order over $5,000 needs the sales director's sign-off. | update_company_playbook | get_current_user | FAIL | FAIL | none |  |

Tokens: 463 input, 40095 read from cache, 528 output.

Widgets are not checked here: see evals/manual-pass.md.
