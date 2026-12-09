-- 0012: which draft an order came from (step 11).
--
-- A draft order lives in the user's UserState Durable Object until
-- submit_draft saves it here. Saving the order (Neon) and clearing the draft
-- (the Durable Object) are two different systems, so they can't share one
-- transaction: if the Worker failed between the two, the draft would still be
-- there and a retry could create the same order twice.
--
-- So each draft carries a random draft_id, saved with its order, and unique per
-- company. A second submit of the same draft finds the order already saved and
-- returns it instead of creating another one: submit_draft is safe to retry.
-- Orders made any other way (create_order, the order form) leave it null.
alter table orders add column draft_id uuid;

create unique index orders_org_id_draft_id_key on orders (org_id, draft_id) where draft_id is not null;

-- No grant needed: stockroom_app's table-level grants on orders (0005) cover
-- the new column, and the row-level security policy (0006) still applies.
