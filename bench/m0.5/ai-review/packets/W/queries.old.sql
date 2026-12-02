-- name: place_order
-- params: pick:pending,paid
INSERT INTO orders (status) VALUES ($1);

-- name: annotate
-- params: int:1:100000 text
UPDATE orders SET note = $2 WHERE id = $1;

-- name: show_order
-- params: int:1:100000
SELECT id, status, note FROM orders WHERE id = $1;
