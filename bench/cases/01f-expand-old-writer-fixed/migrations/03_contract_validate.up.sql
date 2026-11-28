SET application_name = 'migrate';
SET lock_timeout = '2s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '60s';
ALTER TABLE users VALIDATE CONSTRAINT users_email_normalized_not_null;
