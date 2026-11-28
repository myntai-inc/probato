-- name: add_comment
-- params: int:1:2000 text
INSERT INTO comments (post_id, body) VALUES ($1, $2);

-- name: read_post_old
-- params: int:1:2000
SELECT p.id, p.title, (SELECT count(*) FROM comments c WHERE c.post_id = p.id) AS n FROM posts p WHERE p.id = $1;
