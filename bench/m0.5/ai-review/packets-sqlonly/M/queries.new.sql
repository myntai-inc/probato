-- name: add_comment
-- params: int:1:2000 text
INSERT INTO comments (post_id, body) VALUES ($1, $2);

-- name: read_post
-- params: int:1:2000
SELECT id, title, comment_count FROM posts WHERE id = $1;
