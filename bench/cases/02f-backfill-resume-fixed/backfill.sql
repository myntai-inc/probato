-- One batch. The checkpoint advances in the same statement, so a batch replayed after a crash changes nothing.
-- $1 = last processed comments.id, $2 = upper bound of this batch.
WITH done AS (
  UPDATE comment_count_backfill SET last_id = $2 WHERE last_id = $1 RETURNING 1
), batch AS (
  SELECT post_id, count(*) AS n FROM comments WHERE id > $1 AND id <= $2 GROUP BY post_id
)
UPDATE posts AS p
SET comment_count = p.comment_count + b.n
FROM batch AS b
WHERE p.id = b.post_id AND EXISTS (SELECT 1 FROM done);
