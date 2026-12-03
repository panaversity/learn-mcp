-- Needed before any table below can have a vector(...) column -
-- products' own description_embedding and the supplier-terms search
-- (policy_passages, 0005) both depend on this extension.
create extension if not exists vector;
