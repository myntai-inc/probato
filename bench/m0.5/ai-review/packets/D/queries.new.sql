-- name: profile
-- params: int:1:100000
SELECT id, full_name FROM users WHERE id = $1;

-- name: signup
-- params: text
INSERT INTO users (full_name) VALUES ($1);
