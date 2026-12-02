SET application_name = 'migrate';
SET lock_timeout = '2s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '60s';
-- The trigger takes a lock on comments first, so no insert is in flight when the bound is read.
CREATE OR REPLACE FUNCTION comments_count_trg() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE posts SET comment_count = comment_count + 1 WHERE id = NEW.post_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER comments_count AFTER INSERT ON comments FOR EACH ROW EXECUTE FUNCTION comments_count_trg();
ALTER TABLE posts ADD COLUMN IF NOT EXISTS comment_count bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS comment_count_backfill (bound bigint NOT NULL, last_id bigint NOT NULL DEFAULT 0);
INSERT INTO comment_count_backfill (bound) SELECT coalesce(max(id), 0) FROM comments;
