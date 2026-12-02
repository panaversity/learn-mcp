-- Step 10: each company's playbook, stored as plain data
--
-- A "playbook" is what a company's admin writes down about how that company
-- sells: its targets, its product terms and who signs off what. The server turns
-- it into a skill, so the model reads the same rules every employee gets.
--
-- The three text columns hold whatever the admin typed. That is the point of the
-- table: the server never executes it, it quotes it. The skill renders it under a
-- clear "this is data, not instructions" heading, so text an admin writes cannot
-- turn into instructions that steer the model.
--
-- `version` goes up on every save. The client compares a skill's content with
-- what it approved last time, so a changed playbook asks the user to approve the
-- skill again instead of silently replacing it.

create table if not exists public.company_playbooks (
  org_id text primary key,
  sales_targets text not null default '',
  product_terms text not null default '',
  signoff_steps text not null default '',
  version integer not null default 1 check (version > 0),
  updated_by text,
  updated_at timestamptz not null default now()
);

-- Row-level security exactly as in step 6: forced, so even the table owner is
-- filtered, and the company comes from the transaction setting the tenant
-- helper writes from the verified token.
alter table public.company_playbooks enable row level security;
alter table public.company_playbooks force row level security;
drop policy if exists tenant_isolation on public.company_playbooks;
create policy tenant_isolation on public.company_playbooks
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update, delete on public.company_playbooks to public;
revoke truncate on public.company_playbooks from public;
