SET application_name = 'migrate';
SET lock_timeout = '2s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '60s';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_normalized text;
