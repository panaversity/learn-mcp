-- Step 19/21 fix: the reorder playbook for inventory uses its own columns on the existing
-- company_playbook table (which already has forced row-level security and connector grants).
-- Reorder rules: how much to order and when (for example "order 2x the shortfall, minimum 10").
-- Approvers: who must approve a purchase order before it is sent.
ALTER TABLE company_playbook ADD COLUMN IF NOT EXISTS reorder_rules text NOT NULL DEFAULT '';
ALTER TABLE company_playbook ADD COLUMN IF NOT EXISTS approvers text NOT NULL DEFAULT '';
