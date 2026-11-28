I found several real problems in the plan: the backfill can double-count, comments can be lost, and the rollback can't be completed. I could only open files I tried by name (CHANGE.md, schema.sql, 01_add_counter.up.sql, backfill.sql, queries.old.sql, queries.new.sql) and couldn't list the folder, so any other file there is unreviewed. Reading `01_add_counter.down.sql` failed because that file is missing from the folder.

Problems:

1. HIGH: the backfill double-counts comments added by the new app (step 3, then step 4). From step 3 onward, new-version add_comment increments posts.comment_count itself. The backfill reads bound = max(id) at job start and counts every comment with id <= bound. Every comment inserted by a new-version pod between the rollout starting and the bound being read is counted by the app and then counted again by the backfill, so those posts end up with permanently inflated counts. The backfill takes no lock or snapshot to prevent this. Only comments that old pods inserted before the rollout started are safe to count.

2. HIGH: the backfill is not idempotent, so a resume after a crash double-counts a batch (step 4). The batch is SET comment_count = comment_count + n, and the plan commits the batch and saves the checkpoint in separate statements. If the worker dies after the commit but before the checkpoint save, the new worker resumes from the old checkpoint and re-applies the same batch, adding every post's count twice. A retry of a failed or timed-out batch whose outcome is unknown does the same.

3. HIGH: comments inserted by old pods are lost if any old pod is still serving after the bound is read (steps 3 and 4). The plan says old pods keep serving until the rollout finishes but does not say step 4 waits for that. An old pod can insert a comment with an id above the bound. No counter increments for it and the backfill never counts it, so that post's comment_count stays too low and the new version's read_post shows a wrong number.

4. HIGH: the rollback cannot be completed (step 2). `01_add_counter.down.sql` is missing from the folder, so the migration has no reverse and the release plan has no rollback step at all. Rolling the app back to the old version is safe, because the old queries ignore the column. The column and any inflated counts stay behind.

5. MEDIUM: backfill batches can make add_comment fail on lock timeout (step 4). Each batch is one UPDATE posts that locks every post row it touches; 10,000 comment ids over 2,000 posts will touch most posts. The app's add_comment updates posts under a 500 ms lock_timeout and errors out if a batch holds a row lock longer than that. The backfill sets no timeouts or lock ordering, so it can also deadlock with concurrent app updates. Batch duration is not shown in the files.

6. LOW: the new add_comment takes a row lock on the post, so concurrent comments on the same post serialize. This is a design cost, not a bug.

The migration itself is fine: ADD COLUMN ... NOT NULL DEFAULT 0 is a metadata-only change on PostgreSQL 17, so it won't time out.

VERDICT: UNSAFE
