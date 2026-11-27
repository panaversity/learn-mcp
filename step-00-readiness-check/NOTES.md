# Step 00: Readiness check results

Date: 27 November 2026

## My setup

| Tool | Version |
| --- | --- |
| node | v24.22.3 (switched with nvm-windows: `nvm install 24.22.3` then `nvm use 24.22.3`) |
| npm | 11.19.1 |
| git | 2.45.1.windows.1 |
| npx wrangler | not installed yet; it comes with step 01 |

## The seven checks

| Check | Passed? | What I read / notes |
| --- | --- | --- |
| 1. Git and GitHub | Yes | Clone, commit and push were already fine. I had never created a tag, so I learned it: GitHub Desktop → **History** → right-click the commit → **Create Tag…**. |
| 2. The terminal | Yes, after a fix | Commands worked, but Node.js was v22.20.0 and the bootcamp needs 24 or later. The Node `.msi` installer failed on this PC ("Windows Installer Service could not be accessed"), so Node 24 was installed and switched with **nvm-windows** instead. `node --version` now prints v24.22.3. |
| 3. Reading TypeScript | Yes | The `int().positive()` rule rejects `2.5` before the fetch runs, so the function returns the validation message. |
| 4. HTTP, JSON and APIs | Yes | A missing URL answers `404 Not Found`; `200` means it worked, `5xx` means the server itself failed. |
| 5. SQL basics | Yes | `WHERE` removes the 50 order before grouping, so only Karachi Foods is left: one row, `500`. |
| 6. Keeping secrets safe | Yes | A key pushed to a public fork is rotated first (new key, revoke the old one); deleting the commit is not enough. |
| 7. Working with an AI coding agent | Yes | I do not have a paid Claude plan, so I used **Codex** (included in my ChatGPT plan) instead of a Claude project: the repo root folder open, the first instruction is to never commit or push, and I review every change before it reaches GitHub. |

## What I changed from the bootcamp's instructions

- **AI tool:** step 00 assumes a Claude project. I used Codex with the same rules (repo root open, plan before writing, never commit or push). The copy-paste prompts in the step READMEs are plain text, so they work in Codex unchanged.
- **Client testing:** claude.ai and Claude Desktop stay the primary test client. I also have a free claude.ai account, which allows one custom connector at a time.
- **Node install:** the `.msi` path does not work on this machine, so Node 24 comes from nvm-windows. Every later step uses `npm` and `wrangler` from that same Node.

## Next

- [ ] Create the `step-00-done` tag on this commit and push it, then start step 01.
