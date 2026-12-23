-- Step 21 fix: migration 0010 created `events_outbox`/`events` with BIGSERIAL sequences, but never granted
-- sequence USAGE/SELECT to the connector role. INSERT into those tables needs nextval() on the sequence,
-- so create_order failed with "permission denied for sequence events_outbox_seq_seq". Mirrors step 19's 0012.
GRANT USAGE, SELECT ON SEQUENCE events_outbox_seq_seq TO stockroom_connector;
GRANT USAGE, SELECT ON SEQUENCE events_seq_seq TO stockroom_connector;
