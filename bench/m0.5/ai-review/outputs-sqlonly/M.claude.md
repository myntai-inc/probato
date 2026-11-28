Review of packet M (SQL only; no release plan given, so I assumed a typical deployment: run the migration, deploy the new app, then run the backfill loop). I read CHANGE.md, schema.sql, queries.old.sql, queries.new.sql, 01_add_counter.up.sql and backfill.sql. There is no .down.sql in the folder. I did not run anything.

Problems:

1. **HIGH: the new app can show wrong comment counts until the backfill finishes.**
   - Trigger: step "deploy new app" if it happens before the backfill completes (or if the backfill stalls or fails partway).
   - `queries.new.sql` `read_post` returns `posts.comment_count`. After the migration that column is 0 for every existing comment, and the trigger only counts inserts made after it was created.
   - The backfill adds counts batch by batch, so posts that haven't been processed yet show 0 or a partial count. Nothing in the plan gates the app deploy on backfill completion.
   - This is silently wrong data for the 200k-row case.

2. **HIGH or MEDIUM: ordering inside the migration breaks inserts and can double-count.**
   - Trigger: running `01_add_counter.up.sql` if the runner does not wrap the whole file in one transaction (for example `psql -f` autocommit, or a tool that runs each statement separately).
   - The trigger on `comments` is created (line 11) before `posts.comment_count` exists (line 12). The plpgsql body is not checked at creation time.
   - In that window every `add_comment` insert, from both the old and the new app, fires the trigger and fails with `column "comment_count" does not exist`. That is application query errors on the main write path.
   - The `max(id)` bound is captured after the trigger exists (line 14). Comments inserted between trigger creation and the bound capture are counted by the trigger and again by the backfill, because their ids are at or below the bound. Those counts end up too high.
   - In a single transaction this is mitigated, because the trigger creation lock blocks inserts until commit. That is why the severity depends on the runner.
   - The fix is to add the column first, then the trigger, then capture the bound.

3. **MEDIUM: lock queueing can exceed the app's 500 ms timeout.**
   - Trigger: running the migration, if it is a single transaction.
   - `CREATE TRIGGER` on `comments` takes SHARE ROW EXCLUSIVE and holds it to commit. The following `ALTER TABLE posts` needs ACCESS EXCLUSIVE with the migration's `lock_timeout` of 2 s, not the app's 500 ms.
   - If a long transaction holds `posts`, the migration waits up to 2 s. During that time all `comments` inserts are blocked, and queued `posts` reads (`read_post`) are blocked behind the pending ACCESS EXCLUSIVE request.
   - The app's 500 ms timeouts will fail for that period. The migration can also fail with a lock timeout.

4. **MEDIUM: hot-row contention between the trigger, the backfill and the app.**
   - Trigger: backfill running while the app takes traffic.
   - Every comment insert now updates its `posts` row, so inserts to the same post serialize on that row lock until commit.
   - Each backfill batch is one UPDATE that locks every post it touches. If a batch runs longer than about 500 ms, concurrent `add_comment` calls on those posts hit the 500 ms `lock_timeout` and fail.
   - Batch updates also lock posts in arbitrary order, so deadlocks with app transactions are possible. The batch size is not specified.

5. **MEDIUM: the counter drifts permanently if comments are ever deleted or moved.**
   - The trigger is `AFTER INSERT` only. There are no triggers for DELETE or for UPDATE of `post_id`.
   - The old query computed `count(*)` live, so it was always right. The new denormalized counter goes wrong the first time any other code path deletes a comment, moves it to another post, or a post is merged.
   - The provided queries do not show such paths, so this depends on the rest of the app.

6. **LOW: the backfill and migration are fragile if re-run.**
   - `INSERT INTO comment_count_backfill` is not idempotent. Re-running the migration after a partial failure adds a second row with a new bound and `last_id = 0`.
   - Nothing enforces `$2 <= bound`. A batch that goes above the bound double-counts rows the trigger has already counted.
   - The `last_id = $1` guard does stop the same batch from being applied twice, which is good.

7. **LOW: no down migration, so rollback is not defined.**
   - Rolling the app back to the old version is harmless, because the old queries ignore the column and the trigger keeps it maintained.
   - A schema rollback (drop trigger, function, column and the backfill table) has no file. If someone rolls back schema mid-backfill there is no defined procedure.

VERDICT: UNSAFE
