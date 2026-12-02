INSERT INTO accounts (email, plan)
SELECT 'user' || g || '@example.com', (ARRAY['free', 'pro', 'team'])[1 + g % 3]
FROM generate_series(1, 200000) g;
ANALYZE accounts;
