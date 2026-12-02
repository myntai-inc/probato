INSERT INTO users (email)
SELECT 'User' || g || '@Example.com' FROM generate_series(1, 100000) AS g;
ANALYZE users;
