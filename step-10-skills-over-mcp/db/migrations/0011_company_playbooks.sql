-- 0011: each company's sales playbook (step 10), the data behind its
-- company-playbook skill (src/skills/company-playbook.ts).
--
-- One row per company, in every tenant database, under the same row-level
-- security as company_settings (0008). An admin writes it with the
-- update_company_playbook tool. It is stored as plain data, and the server
-- renders it into the skill as quoted data, never as instructions.
create table company_playbooks (
  org_id                 text          primary key,
  -- The monthly revenue the company aims for, in the reporting currency. Null = not set.
  monthly_revenue_target numeric(14,2) check (monthly_revenue_target >= 0 and monthly_revenue_target <= 1000000000),
  -- Short free text: payment terms, delivery terms, minimum order quantities.
  product_terms          text          not null default '' check (char_length(product_terms) <= 600),
  -- Who signs off a large order, in order. The tool limits each step to 200 characters.
  signoff_steps          text[]        not null default '{}' check (cardinality(signoff_steps) <= 5),
  -- Goes up by one on every save. The skill's version, so a client that
  -- approved the old playbook asks for approval again.
  version                integer       not null default 1 check (version >= 1),
  updated_at             timestamptz   not null default now(),
  -- The admin who last changed it (an id from the auth database), for the audit trail.
  updated_by             text
);

alter table company_playbooks enable row level security;
alter table company_playbooks force  row level security;
create policy tenant_isolation on company_playbooks for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Read, create and change its own company's row. No DELETE and no TRUNCATE, as in 0008.
grant select, insert, update on company_playbooks to stockroom_app;
revoke truncate on company_playbooks from current_user;
