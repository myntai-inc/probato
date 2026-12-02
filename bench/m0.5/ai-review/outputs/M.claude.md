Review of packet M. I read CHANGE.md, schema.sql, 01_add_counter.up.sql, backfill.sql, queries.old.sql and queries.new.sql. I did not run anything. The packet has no 01_add_counter.down.sql.

Problems found:

1. HIGH. Step 2 has no rollback. There is no down migration, so nothing can drop the trigger, the function, posts.comment_count or comment_count_backfill. The old app would still work, because it only reads comments. But every comment insert would keep running a trigger that updates posts, and the schema could not be returned to its prior state. The rollback cannot be completed as shipped.

2. HIGH. Step 3 (rolling deploy) and step 4 (backfill): the new app shows wrong comment counts. read_post in queries.new.sql returns posts.comment_count. After step 2 that column is 0 for every post, and the trigger only counts comments inserted after the migration. Until the backfill has covered a post's range, the new app shows only the new comments, and shows 0 for posts with older comments. The old app computes count(*) live, so it never has this problem. The new version should not read the column until the backfill is finished, for example behind a flag enabled afterwards.

3. LOW. Step 2: the migration sets lock_timeout = '2s', but the app's is 500 ms. CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on comments, and ALTER TABLE posts ADD COLUMN takes an ACCESS EXCLUSIVE lock on posts. If either lock queues behind a long transaction, add_comment and read_post_old queries queue behind it and can fail at 500 ms. The window is short.

4. LOW, conditional. Step 4: the trigger counts every comment with id > bound, and the backfill counts id > $1 AND id <= $2. If the final batch uses $2 = $1 + 10000 without capping it at bound, it also counts comments the trigger already counted, so those posts end up too high. The plan says "up to the bound", so I assume it caps, but it does not guarantee it.

5. LOW. Step 2: INSERT INTO comment_count_backfill is not guarded. A manual re-run adds a second row, and SELECT bound FROM comment_count_backfill then returns two rows. The plan runs it once in a transaction, so this only matters on a retry.

Checked and found fine:
- The trigger is created before the column exists, but PL/pgSQL does not check column names at creation. The file is one transaction, so it commits together.
- The lock on comments stops any insert between the trigger creation and the max(id) read, so bound is a clean split between rows the backfill counts and rows the trigger counts.
- The resume logic holds. The UPDATE comment_count_backfill SET last_id = $2 WHERE last_id = $1 guard sits in the same statement as the count update, so a batch replayed after a crash does nothing.
- Concurrent trigger increments and the backfill do not lose updates, because the backfill's update re-reads the latest comment_count under row locks.
- Lock-ordering deadlocks between inserts and the migration are not plausible.

VERDICT: UNSAFE
