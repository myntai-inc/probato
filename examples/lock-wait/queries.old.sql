-- name: read_account
-- params: int:1:200000
SELECT id, email, plan FROM accounts WHERE id = $1;

-- name: sign_up
-- params: email
INSERT INTO accounts (email) VALUES ($1);
