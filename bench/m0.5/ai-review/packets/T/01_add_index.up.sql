SET application_name = 'migrate';
SET lock_timeout = '2s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '60s';
CREATE INDEX IF NOT EXISTS events_payload_idx ON events (payload, kind);
