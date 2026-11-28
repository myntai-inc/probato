-- One batch of the backfill. $1 = last processed id, $2 = upper bound of this batch.
UPDATE users
SET email_normalized = lower(email)
WHERE id > $1 AND id <= $2 AND email_normalized IS NULL;
