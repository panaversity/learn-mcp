-- Idempotency key for stock movement retries after protocol-native confirmation.
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS operation_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_company_operation
  ON stock_movements(company_id, operation_id)
  WHERE operation_id IS NOT NULL;
