INSERT INTO orders (status)
SELECT (ARRAY['pending', 'paid', 'cancelled'])[1 + (g % 3)] FROM generate_series(1, 100000) AS g;
ANALYZE orders;
