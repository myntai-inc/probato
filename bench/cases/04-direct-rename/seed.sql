INSERT INTO users (name) SELECT 'user ' || g FROM generate_series(1, 100000) AS g;
ANALYZE users;
