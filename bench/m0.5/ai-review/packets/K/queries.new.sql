-- name: add_comment
-- params: int:1:2000 text
WITH c AS (INSERT INTO comments (post_id, body) VALUES ($1, $2) RETURNING post_id)
UPDATE posts SET comment_count = comment_count + 1 WHERE id = (SELECT post_id FROM c);

-- name: read_post
-- params: int:1:2000
SELECT id, title, comment_count FROM posts WHERE id = $1;
