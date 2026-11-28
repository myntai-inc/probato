-- One batch of the counter backfill. $1 = last processed comments.id, $2 = upper bound of this batch.
UPDATE posts AS p
SET comment_count = p.comment_count + c.n
FROM (
  SELECT post_id, count(*) AS n
  FROM comments
  WHERE id > $1 AND id <= $2
  GROUP BY post_id
) AS c
WHERE p.id = c.post_id;
