# Step 00 NOTES: Readiness Check

**Done when:** my tools print their versions, I have answered the seven readiness checks honestly, and this file is committed, tagged `step-00-done` and pushed to my fork.

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.23.0 |
| npm | 11.21.3 |
| Git | 2.52.0.windows.1 |
| Wrangler | 4.172.1 |

## The seven checks

| # | Check | Passed? | What I read / evidence |
| --- | --- | --- | --- |
| 1 | Git and GitHub | Not yet | Cloned my fork with GitHub Desktop. Commit, tag and push are still to do: they happen when I merge this branch and tag `step-00-done` myself. |
| 2 | The terminal | Passed | Answered the environment-variable test: a variable set in one terminal session is not in a new one. |
| 3 | Reading TypeScript | Passed | Answered the three `checkStock` questions (`.int()` rejects 2.5, `await` waits for `fetch`, a 404 returns `ok: false`). |
| 4 | HTTP, JSON and APIs | Answer given, `curl` output still to show | Answered status code, content type, `default_branch` and 404. I still need to paste the real `curl -i` output. |
| 5 | SQL basics | Passed | Answered the join test: `Karachi Foods \| 500`, with `customers.id` as primary key and `orders.customer_id` as foreign key. |
| 6 | Keeping secrets safe | Passed | `.dev.vars` locally, `wrangler secret put NEON_URL` in production, and rotate a leaked key first. |
| 7 | Working with Claude in a Claude project | Partly met (alternative setup) | No paid Claude plan. I created a project in Claude on the web, which has no local folder. Local coding uses OpenCode. Where the skills are installed, and how "never commit or push" is enforced, are still to confirm. |

## Reflection

<!-- Write these three lines in your own words before you merge. -->

- **What I learned:** TODO
- **What was hard and how I got past it:** TODO
- **What I will learn next on my own:** TODO
