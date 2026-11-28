SET application_name = 'migrate';
SET lock_timeout = '2s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '60s';
INSERT INTO order_statuses (code) VALUES ('refunded') ON CONFLICT (code) DO NOTHING;
