-- Backs the company-playbook skill (src/skills.ts): plain data a
-- company admin writes about their own sales targets, product terms
-- and sign-off steps. Rendered into the skill's SKILL.md as quoted
-- data under a clear heading - never as instructions the model should
-- follow - but that framing happens at render time, in src/skills.ts;
-- this table just stores what was typed, like every other settings
-- table since step 6.
create table company_playbooks (
  org_id text primary key,
  sales_targets text not null default '',
  product_terms text not null default '',
  sign_off_steps text not null default '',
  updated_at timestamptz not null default now()
);

alter table company_playbooks enable row level security;
alter table company_playbooks force row level security;
create policy tenant_isolation on company_playbooks
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
