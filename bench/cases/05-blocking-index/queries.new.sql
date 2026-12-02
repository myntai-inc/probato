-- name: track
-- params: int:1:50000 text
INSERT INTO events (account_id, kind, payload) VALUES ($1, 'click', $2);
