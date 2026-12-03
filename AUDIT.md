# Submission audit

Checked on 2026-12-02 against the rubric in `SUBMITTING.md` (section 8 and 9) of
`panaversity/learn-mcp` at commit `ad3eb75`, the newest copy available locally. This fork is
31 commits behind that commit, so the rubric text here may lag the live repo. Re-check after syncing.

This file is a status record only. It is not part of the course, and it is not graded.

## What the rubric requires for each step

- Tag `step-NN-done` pushed to the fork. Verified: all 21 tags exist on `origin`.
- `claude.png` and `chatgpt.png` in the step folder (more files allowed, such as `claude-2.png`).
- `NOTES.md` with the live `/mcp` URL at the top, and the three reflection lines, in the
  student's own words.
- A recorded project defence for steps 4, 8, 10, 15, 18 and 21. Pass or fail.
- Capstone (step 21): required-reading paragraph in `NOTES.md`, and at least 14 of 20 points.
- The server must be reachable at the URL given. An unreachable URL is an automatic fail.

## Step-by-step status

Legend: **Yes** = present and verified. **No** = missing. **Partial** = some evidence, not complete.
**Unknown** = not checked in this audit.

| Step | Tag | claude.png | chatgpt.png | Live URL in NOTES | Reflection lines | Defence | Live status (from NOTES) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 hello-world | Yes | No | No | Yes | No | n/a | Confirmed in both clients, 2026-12-02 |
| 02 tool-design | Yes | No | No | Yes | No | n/a | Confirmed in both clients, 2026-12-02 |
| 03 resources-and-prompts | Yes | No | No | Yes | No | n/a | Tools work in both. Resource attach not found in either client |
| 04 auth | Yes | No | No | Yes | No | **No (required)** | Claude connector retest pending |
| 05 relational-databases | Yes | No | No | **No** | No | n/a | Deployed and verified in both clients per NOTES |
| 06 neon-production | Yes | No (screenshots folder has differently named files) | No | **No** | No | n/a | Confirmed in both clients, 2026-12-02 |
| 07 multi-tenancy | Yes | No | No | **No** | No | n/a | **Not deployed.** Blocked: Neon branch and Hyperdrive slots |
| 08 semantic-search | Yes | No | No | Yes | No | **No (required)** | Deployed and measured per NOTES |
| 09 generative-ui | Yes | No | No | Yes | No | n/a | Deployed and debugged per NOTES |
| 10 skills-over-mcp | Yes | No | No | Yes | No | **No (required)** | Deployed and tested per NOTES |
| 11 durable-objects | Yes | No | No | Yes | No | n/a | ChatGPT section present. **Live status Unknown** |
| 12 queues | Yes | No | No | Yes | No | n/a | ChatGPT section present. **Live status Unknown** |
| 13 workflows | Yes | No | No | Yes | No | n/a | ChatGPT section present. **Live status Unknown** |
| 14 tasks | Yes | No | No | Yes | No | n/a | ChatGPT section present. **Live status Unknown** |
| 15 events | Yes | No | No | Yes | No | **No (required)** | ChatGPT section present. **Live status Unknown** |
| 16 security-hardening | Yes | No | No | Yes | No | n/a | Test results recorded. Live status Unknown |
| 17 testing-observability | Yes | No | No | Yes | No | n/a | Tests pass. **Eval set blocked on an API key** |
| 18 deploy-and-test | Yes | No | No | Yes | No | **No (required)** | Staging deployed, but its Hyperdrive configs are gone. Cross-client test not run. **Production not deployed** |
| 19 generative-ui-dashboard | Yes | No | No | Yes | No | n/a | Claude pass 5 of 5. ChatGPT not recorded |
| 20 billing-and-distribution | Yes | No | No | Yes | No | n/a | Claude and ChatGPT pass per NOTES |
| 21 capstone | Yes | No | No | Yes | No | **No (required)** | Claude and ChatGPT pass. Screenshots (3+ each) pending. **Required-reading paragraph missing** |

## Cross-cutting gaps

1. **No screenshots committed under the required names.** Zero `claude.png` and zero `chatgpt.png`
   files exist in any step folder. This affects the "Works in Claude" and "Works in ChatGPT" points
   for every step, even where the step works live.
2. **No reflection lines in any `NOTES.md`.** The three required lines (what you learned, what was
   hard, what you will learn next) are absent from all 21 files.
3. **No project defence recorded.** Steps 4, 8, 10, 15, 18 and 21 each need one before they pass.
4. **Capstone required-reading paragraph missing** from step 21's `NOTES.md`.
5. **Live URLs missing** from steps 5, 6 and 7's `NOTES.md`.
6. **Step 7 and step 18 are not live.** Step 7 was never deployed. Step 18's staging Hyperdrive
   configs are gone (`code 2006`), so its staging server can't reach the database.
7. **Steps 4 to 12 Workers are not confirmed reachable** (Board item).
8. **Neon branches are shared across steps 7 to 20**, not one per step (Board item).
9. **"In my words" sections** were drafted with Claude. The Board asks for the student to write
   them first, then have Claude review.
10. **CLIENT.md acceptance tests were run by Claude**, labelled as such. A real person should run them.

## Items that need your action (cannot be done from here)

- Save the Claude and ChatGPT screenshots for each step, crop out private details, and name them
  `claude.png` and `chatgpt.png`.
- Write the reflection lines and the step-21 required-reading paragraph yourself.
- Record the defences for steps 4, 8, 10, 15, 18 and 21.
- Decide which Hyperdrive and Neon resources to free, so steps 7 and 18 can go live.

## Summary

- Tags: 21 of 21 present.
- Screenshots under the required names: 0 of 21 steps.
- Reflection lines: 0 of 21 steps.
- Defences recorded: 0 of 6 required.
- Live status verified in both clients: steps 1, 2, 5, 6, 19 (Claude only), 20, 21 (Claude and ChatGPT), and 8, 9, 10 per notes.
