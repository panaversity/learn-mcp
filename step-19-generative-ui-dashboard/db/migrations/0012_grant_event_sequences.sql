-- Step 19 fix: the connector role could INSERT into events_outbox / events but had no USAGE on their
-- bigserial sequences, so every event write (for example create_order's transactional outbox) failed with
-- "permission denied for sequence events_outbox_seq_seq". GRANT is idempotent, so this is safe to re-run.
-- Applied to EVERY tenant database (shared + each dedicated enterprise DB) -- see `npm run db:migrate:all`.
GRANT USAGE, SELECT ON SEQUENCE events_outbox_seq_seq TO stockroom_connector;
GRANT USAGE, SELECT ON SEQUENCE events_seq_seq TO stockroom_connector;
