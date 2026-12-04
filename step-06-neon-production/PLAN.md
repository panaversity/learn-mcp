# Step 06 Implementation Plan

## Goal
Make step-05's data access production-ready with Hyperdrive, write operations, and row-level security.

## Infrastructure Setup (Manual - You Do This)

### 1. Create D1 Database
```bash
npx wrangler d1 create learn-mcp-step-06-auth
# Copy database_id and update wrangler.jsonc
```

### 2. Apply D1 Migrations
```bash
npx wrangler d1 migrations apply learn-mcp-step-06-auth --local
npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote
```

### 3. Create Neon Branches
In Neon Console:
- Create branch `step-06` from `step-05`
- Create branch `step-06-dev` from `step-06` (for development)

### 4. Create Database Roles
```sql
-- Owner role (runs migrations, can alter schema)
CREATE ROLE neondb_owner WITH LOGIN PASSWORD 'generated-password';
GRANT ALL ON DATABASE neondb TO neondb_owner;

-- Connector role (read/write data only, no schema changes, no BYPASSRLS)
CREATE ROLE stockroom_connector WITH LOGIN PASSWORD 'generated-password';
GRANT CONNECT ON DATABASE neondb TO stockroom_connector;
GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector;
-- Explicitly NO BYPASSRLS
```

### 5. Create Hyperdrive Config
```bash
npx wrangler hyperdrive create step-06-prod \
  --connection-string="postgresql://stockroom_connector:password@host/db"
# Copy hyperdrive_id and add to wrangler.jsonc
```

## Code Changes

### Phase 1: Hyperdrive Integration
- [ ] Add Hyperdrive binding to wrangler.jsonc
- [ ] Update db.ts to accept Hyperdrive connection
- [ ] Remove direct DATABASE_URL usage (Hyperdrive only in production)
- [ ] Keep DATABASE_URL for local dev and migrations

### Phase 2: Row-Level Security
- [ ] Migration 0006: Add RLS policies to all business tables
  - `ALTER TABLE customers ENABLE ROW LEVEL SECURITY`
  - `ALTER TABLE customers FORCE ROW LEVEL SECURITY`
  - `CREATE POLICY customers_policy ON customers USING (org_id = current_setting('app.tenant_id', true)::text) WITH CHECK (org_id = current_setting('app.tenant_id', true)::text)`
  - Repeat for: categories, products, orders, order_items
- [ ] Update db.ts: set tenant per transaction
  - `set_config('app.tenant_id', $1, true)` from verified org_id
  - Transaction-scoped (third param = true)
- [ ] Test: query without tenant set returns 0 rows (fails closed)

### Phase 3: List Tools with Pagination
- [ ] Add `list_orders` tool
  - Cursor pagination (after order_id)
  - Filters: customer_id, from/to dates, status
  - Page size: 20-100, default 20
  - Returns: order summary + line count per order
- [ ] Schema: cursor-based pagination input/output

### Phase 4: Summary Tools
- [ ] Add `get_sales_summary` tool
  - Aggregation by: month, product, or customer
  - Returns totals, not individual rows
  - Fits model context

### Phase 5: Transactional Write Tool
- [ ] Add `create_order` tool
  - Input: customer_id, array of line items (product_id, quantity)
  - Validation: customer exists, products exist, quantities > 0
  - Transaction: insert into orders + order_items atomically
  - Scoped to caller's org_id
  - unit_price copied from products.unit_price at time of order

### Phase 6: Close RLS Gaps
- [ ] org_id in every composite key (already done in step-05)
- [ ] Identical "not found" errors
- [ ] No SECURITY DEFINER functions
- [ ] No views without security_invoker
- [ ] No TRUNCATE grant for either role
- [ ] Hyperdrive query caching OFF
- [ ] No rows in logs (redact in error messages)

### Phase 7: Data Matrix Test
- [ ] Test suite: act as Company A, try to access Company B's data
- [ ] Test all tables: customers, products, orders, order_items, categories
- [ ] Plant bugs: query without org_id filter, must catch
- [ ] All tests must pass before deployment

## Testing Checklist
- [ ] Migrations apply cleanly to fresh step-06 branch
- [ ] RLS policies prevent cross-tenant access
- [ ] list_orders paginates correctly
- [ ] create_order validates and commits atomically
- [ ] Data matrix test passes (no cross-tenant leaks)
- [ ] Deploy succeeds
- [ ] Works in Claude Desktop / ChatGPT (OAuth flow)

## Key Decisions
1. **Hyperdrive vs direct connection**: Use Hyperdrive in production, DATABASE_URL for local dev and migrations
2. **RLS enforcement**: FORCE ROW LEVEL SECURITY so even owner can't bypass
3. **Fail closed**: current_setting(..., true) returns NULL if not set → sees nothing
4. **Transaction scope**: set_config with third param true = transaction-only
5. **Write validation**: Check existence, quantities, org_id before insert
