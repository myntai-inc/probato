INSERT INTO posts (title) SELECT 'post ' || g FROM generate_series(1, 2000) AS g;
INSERT INTO comments (post_id, body)
SELECT 1 + ((g - 1) / 100) % 2000, 'comment ' || g FROM generate_series(1, 200000) AS g;
ANALYZE posts;
ANALYZE comments;
