# Cross-client test plan

A manual checklist to run against a deployed environment (normally staging, before promoting to
production) in each target client. Check one tool/widget at a time; note the actual result, not
just pass/fail, since a client-specific quirk is exactly what this plan exists to catch.

## Before you start

- [ ] Note which environment you're testing (staging/production) and its URL.
- [ ] Sign in with a real account in each client being tested.
- [ ] Have a second test account ready for the member-management and tenant-isolation checks.

## claude.ai / Claude Desktop

Primary target client — most tools were last verified live here (see step 16 and step 17's
NOTES.md).

- [ ] Connect the server as a custom connector; confirm sign-in completes and the tool list loads.
- [ ] `list_my_companies`, `list_company_members`, `get_company_settings` — read-only tools return
      real data.
- [ ] `update_company_settings`, `update_company_playbook` — writes succeed and a follow-up read
      reflects the change.
- [ ] `invite_member` then `remove_member` — confirm the elicitation/confirmation round-trip from
      step 16 actually renders as a form in this client, not just as text.
- [ ] `describe_schema`, `answer_business_question` (at least 2 of the 10 named questions),
      `compare_designs` — each returns a sensible answer in prose, not a raw dump.
- [ ] `create_order`, `add_to_draft` → `view_draft` → `submit_draft`, `clear_draft` —
      the multi-step draft flow works across separate messages in the same conversation.
- [ ] `bulk_import_orders` with a small CSV, then `get_import_status` — status reflects the real
      outcome (including at least one deliberately bad row).
- [ ] `start_sales_report` → `get_report_status` → `approve_report` — the Workflow's pause-for-
      approval step actually waits for the real `approve_report` call.
- [ ] `subscribe_events`, `list_recent_events` — a `create_order` call produces a visible
      `order.created` event shortly after.
- [ ] `search_sales_policy`, `find_products`, `add_policy_document` — semantic search returns
      relevant results, and replacing a policy document actually replaces it (old content isn't
      still searchable).
- [ ] **Widgets render inline, not as plain text**: `list_orders` (table), `get_sales_summary`
      (chart), `new_order_form` (form) — confirm each shows the actual interactive widget, not a
      JSON dump or a text description of one.
- [ ] **Tenant isolation**: sign in as a second test account/company; confirm it sees none of the
      first company's orders, members or settings.

## ChatGPT (developer mode)

Secondary target client. Record every difference from Claude, even small ones — tool descriptions
and widget rendering are the two most likely places ChatGPT and Claude disagree.

- [ ] Connect the server; confirm sign-in and the tool list load the same way.
- [ ] Repeat the read-only checks above (`list_my_companies`, `get_company_settings`,
      `describe_schema`, `answer_business_question`).
- [ ] Repeat `create_order` and the full draft flow.
- [ ] **Widgets**: confirm `list_orders`/`get_sales_summary`/`new_order_form` render as widgets in
      ChatGPT too, not just in Claude — this is the step's own README's named risk (client-specific
      widget support), and MCP Apps support differs by host and by release, so check this against
      the actual client-support matrix linked in this step's README before assuming a failure here
      is a bug in the server rather than a client limitation.
- [ ] Repeat the elicitation/confirmation check (`remove_member`) — note whether ChatGPT's client
      actually supports elicitation at all; if not, note that the two-call fallback (step 16's
      acknowledged gap) would be needed here and currently isn't built.
- [ ] Repeat the tenant-isolation check with the second test account.

## After the run

- [ ] File every difference found (not just failures) as a line in this document's own "Known
      differences" section below, or in `NOTES.md`.
- [ ] Decide, per difference: fix the server (a tool description change, a widget fallback), or
      document it as a known client limitation and move on.

## Known differences (fill in as you run this)

| Check | claude.ai/Desktop | ChatGPT | Notes |
| --- | --- | --- | --- |
| _(fill in as you test)_ | | | |
