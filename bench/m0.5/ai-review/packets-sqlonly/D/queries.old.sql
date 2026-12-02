-- name: profile
-- params: int:1:100000
SELECT id, name FROM users WHERE id = $1;

-- name: signup
-- params: text
INSERT INTO users (name) VALUES ($1);
