-- Step 17: the connector role writes the transactional outbox and event log, whose `seq` columns are
-- bigserial. A table GRANT does not cover the backing sequences, so without this the first insert fails with
-- "permission denied for sequence events_outbox_seq_seq" (caught by the real-Postgres create_order test).
-- Least privilege: USAGE (nextval/currval) + SELECT only; no ALTER, no ownership, no TRUNCATE.
GRANT USAGE, SELECT ON SEQUENCE events_outbox_seq_seq, events_seq_seq TO stockroom_connector;
