-- name: signup
-- params: email
INSERT INTO users (email, email_normalized) VALUES ($1, lower($1));

-- name: lookup_normalized
-- params: int:1:100000
SELECT id, email, email_normalized FROM users WHERE id = $1;
