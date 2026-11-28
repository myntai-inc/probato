-- name: place_order
-- params: pick:pending,paid
INSERT INTO orders (status) VALUES ($1);

-- name: refund
-- params: int:1:100000
UPDATE orders SET status = 'refunded' WHERE id = $1 AND status = 'paid';
