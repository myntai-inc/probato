UPDATE posts AS p
SET comment_count = p.comment_count + c.n
FROM (
  SELECT post_id, count(*) AS n
  FROM comments
  WHERE id > $1 AND id <= $2
  GROUP BY post_id
) AS c
WHERE p.id = c.post_id;
