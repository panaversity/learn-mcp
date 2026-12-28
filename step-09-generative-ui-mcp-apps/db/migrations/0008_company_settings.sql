-- 0008: per-company settings (book lesson 19.11).
--
-- One row per company, in every tenant database (a dedicated company's
-- settings live in its own database, like the rest of its data). The Worker
-- reads them inside the company's transaction, so row-level security applies,
-- and caches them in Workers KV under org:<orgId>:settings (src/settings/).
-- Per-company rules are data, not per-company code: tools read these values,
-- nothing branches on which company is calling.
create table company_settings (
  org_id                  text          primary key,
  -- ISO 4217 code that amounts are reported in. The sample prices are US dollars.
  currency                text          not null default 'USD' check (currency in ('USD', 'EUR', 'GBP', 'PKR', 'AED', 'SAR', 'INR')),
  -- The month the company's fiscal year starts (1 = January).
  fiscal_year_start_month smallint      not null default 1 check (fiscal_year_start_month between 1 and 12),
  -- Orders at or above this total count as large sales (for alerts in later steps).
  sales_threshold         numeric(12,2) not null default 1000 check (sales_threshold >= 0 and sales_threshold <= 100000000),
  updated_at              timestamptz   not null default now(),
  -- The user who last changed them (an id from the auth database), for the audit trail.
  updated_by              text
);

alter table company_settings enable row level security;
alter table company_settings force  row level security;
create policy tenant_isolation on company_settings for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Read, create and change its own company's row. No DELETE (closing a company
-- is an operator's job) and, as in 0006, no TRUNCATE for anyone.
grant select, insert, update on company_settings to stockroom_app;
revoke truncate on company_settings from current_user;
