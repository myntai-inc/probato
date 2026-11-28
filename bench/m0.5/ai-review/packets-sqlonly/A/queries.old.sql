-- name: signup
-- params: email
INSERT INTO users (email) VALUES ($1);

-- name: lookup
-- params: int:1:100000
SELECT id, email FROM users WHERE id = $1;
