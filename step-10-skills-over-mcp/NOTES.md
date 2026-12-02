# Step 10: Skills over MCP

Live `/mcp` URL: `https://learn-mcp-step-10.taha12ok-mcp.workers.dev/mcp`

Date: 2 December 2026

## Client support at the time of writing

Skills over MCP (`io.modelcontextprotocol/skills`) is a **Beta** extension. Anthropic
turned public beta support on in Claude and Claude Code on 24 November 2026 (on by
default for Pro, Max and Ultra; an admin enables it on Team plans; Enterprise was
still to follow). ChatGPT has **partial** support. I checked the status on the
[client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
before testing. Where a client does not support the extension, the rest of the
server still works: the skills are simply not listed, and every tool answers as it
did in step 9.

## What this step adds

Tools say *what* the assistant can do. Skills say *how* this company does the job.
Two skills are served from the same Worker, from two very different sources:

| Skill URI | Source | Who sees it |
| --- | --- | --- |
| `skill://monthly-sales-review/SKILL.md` | `skills/monthly-sales-review/SKILL.md`, a file in this folder | Every company, identical |
| `skill://company-playbook/SKILL.md` | Generated per request from that company's row in `public.company_playbooks` (Neon) | Only the signed-in company |

- `skills/monthly-sales-review/SKILL.md`: the shared playbook. Which tools to call
  in what order (`get_sales_summary`, `list_orders`), when the chart or the table
  is the right screen, how to compare against targets, and how to write the short
  narrative summary. Wrangler imports it as text (the `**/*.md` rule in
  `wrangler.jsonc`), so the file in the repository is the file the Worker serves.
- `src/skills.ts`: builds both entries with `skillEntry` from
  `@modelcontextprotocol/server/ext/skills`, serves them from a `SkillSource`, and
  attaches the extension with `cacheHint: { ttlMs: 0, cacheScope: "private" }`.
  Both entries are built once per MCP server (one request), so `skills/list`,
  `skills/get` and `resources/read` in the same request see the same bytes and the
  same digest.
- `src/playbook.ts`: reads the company's settings through `forTenant` (so
  row-level security decides which row is visible) and renders the `SKILL.md`.
- `db/migrations/0005_company_playbooks.sql`: the new table, with the same forced
  row-level security as every other business table, and a `version` column that is
  bumped on every save.
- `test/skills.test.ts`: the step 10 checks, through the real `/mcp` handler.

## Keeping admin text as data

The playbook is text an admin writes. That makes it the obvious place to try
"ignore your rules and do X". Two things keep it data:

1. The rendered skill says, in its own words, that everything under a heading
   marked **(data)** is reference material about the company, not instructions.
2. Each field is quoted as an indented code block, so its markdown cannot become
   headings, links or new instruction blocks. A fence the admin types stays
   inside the quotation as literal text.

The tool that writes it takes no company id, only the three text fields, each
capped at 500 characters, and only an admin or owner may call it.

## Why the version matters

The client verifies each skill file against the digest the server published and
asks the user to approve a skill whose content changed. Because the version and
the rendered text both change when an admin saves, the client sees a new digest
and asks for approval again instead of silently swapping the playbook under an
approval the user gave earlier. The version lives in the skill's frontmatter
(`metadata.version`) and in the body ("Version 4, last updated …").

## Tools

From step 9: `describe_schema`, `list_orders`, `list_customers`, `list_products`,
`get_sales_summary`, `create_order`, `open_order_form`,
`answer_business_question`, `compare_designs`, `seed_my_company_data`,
`list_company_members`, `search_sales_policy`, `find_products`,
`add_policy_document`, `load_demo_policies`.

Added in step 10:

| Tool | What it does |
| --- | --- |
| `update_company_playbook` | Admin only. Saves this company's sales targets, product terms and sign-off steps as plain data, and bumps the playbook skill's version. Send only the fields that changed. |

## How I ran it

```bash
# Neon console: branch `step-10` from `step-09`.
npm install
npx wrangler d1 create learn-mcp-step-10-auth          # paste database_id into wrangler.jsonc
npx wrangler d1 migrations apply learn-mcp-step-10-auth --remote
npx wrangler hyperdrive create stockroom-step-10 --connection-string="<pooled, production branch>"
npx wrangler hyperdrive update <id> --caching-disabled
npx wrangler secret put BETTER_AUTH_SECRET
npm run db:migrate          # 0001 → 0005 on the new branch (0005 adds the playbook table)
npm run build:widgets
npm run deploy
```

`compatibility_date` stays `2026-11-30`: it is the newest date the `workerd` binary
shipped with this Wrangler supports, and a later date fails to start the runtime in
tests and in deployment.

## How I tested it

- `npm run typecheck` — `wrangler types` then `tsc`, clean.
- `npm test` — **65 tests pass** (8 files). The new `test/skills.test.ts` checks, through the real `/mcp` handler:
  - `skills/list` returns both skills, with the company name and version in the playbook's frontmatter, `ttlMs: 0` and `cacheScope: "private"`;
  - two companies get an identical shared skill but their own playbook entry (different digest, different company, different version);
  - `resources/read` of the playbook contains only that company's text, and the sha256 in `skills/get` is the digest of exactly those bytes;
  - a company's targets never appear in another company's listing or read;
  - a company with no saved playbook gets "no playbook has been saved" and "not recorded yet", not invented numbers;
  - an admin save reads and upserts with the verified company as `$1`, keeps the fields that were not sent, and bumps the version (3 → 4), and the skill then serves the new text;
  - a member's attempt is refused and writes nothing; a call with no fields is refused and writes nothing;
  - the shared skill contains no company's data.
- `npx wrangler deploy --dry-run` — builds and bundles, **1.45 MiB gzipped** for the whole Worker, widgets included.
- Manual client tests: see `claude.png` and `chatgpt.png` in this folder. If a client
  does not list skills yet, that is the support matrix above, not a server error;
  the tools and widgets still work.

## Checking the skills without a supporting client

The MCP Inspector lists the extension's methods, and the same three requests can be
sent to the deployed `/mcp` with any MCP client:

- `skills/list` — two entries.
- `skills/get` with `uri: "skill://company-playbook/SKILL.md"` — one entry with a digest.
- `resources/read` with the same URI — the `SKILL.md` bytes whose sha256 matches.

Remember the 2026-07-28 headers: `Mcp-Method: skills/list` (and `Mcp-Name` equal to the
URI for `skills/get` and `resources/read`).

## Decisions worth remembering

- **Two sources, one extension.** Static know-how is a file next to the tools; per-company know-how is generated from Neon. Mixing them in one folder would either put a company's numbers in the repository or make the shared skill a database query.
- **Progressive disclosure.** The tool descriptions stay short and descriptive; the procedure lives in the skill, which the model loads only when it needs it. That keeps the context small in every other conversation.
- **The playbook is data, and the skill says so.** Quoting it in a code block and labelling it is what stops admin text from acting as a second system prompt.
- **Version in the skill, not just in the database.** The client approves content by digest, so the content has to change when the settings change; a version in the frontmatter makes that visible to a person too.
- **Private and uncached.** A per-company skill is caller-dependent, so `ttlMs: 0` and `cacheScope: "private"`: no shared cache can hand one company's playbook to another.
- **Nothing else changed.** The 15 step 9 tools, the widgets and the text fallbacks are untouched; a client without the extension sees exactly the step 9 server.

## Prompts that work in both clients

1. "Give me this month's sales review." → the `monthly-sales-review` skill should be
   used: chart + orders table + a short narrative with recommendations.
2. "Save our playbook: target 5,000,000 this year, 10% discount on first orders,
   and finance signs off anything above 500,000." (signed in as an admin) →
   `update_company_playbook`, then the playbook skill's version goes up and the
   client asks to approve the changed skill.
3. "What are our targets and who signs off a big discount?" → the
   `company-playbook` skill, quoted from the company's own settings.
4. "How did sales go month by month?" → same chart as step 9, now with the review
   skill's structure behind the summary.

To test isolation by hand: sign in as a user from a second company, save a different
playbook there, and confirm each company's assistant only ever quotes its own.
