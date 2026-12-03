-- Row-level security on every business table, the same pattern as
-- the sales server (step 6): USING and WITH CHECK against
-- current_setting('app.tenant_id', true), set per transaction
-- (src/db.ts's forTenant) - the real backstop even if a bug in a
-- tool's own SQL ever dropped its WHERE org_id = $1 clause.
do $$
declare
  t text;
begin
  foreach t in array [
    'categories', 'suppliers', 'products', 'company_settings',
    'stock_movements', 'purchase_orders', 'purchase_order_items'
  ]
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;
