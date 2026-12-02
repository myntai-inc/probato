Review of packet K (PostgreSQL 17, posts.comment_count counter column). No release plan was given, so I assumed a typical rolling deploy: migrate, backfill, then roll out the new app, with old and new app instances running side by side for a while.

Problems:

1. HIGH - Backfill is non-idempotent and unsafe against concurrent writes. Trigger: the backfill step, run while new-app instances are live, or on any retry or resume. backfill.sql does SET comment_count = p.comment_count + c.n, which is additive. New-app add_comment also increments the counter, so a comment inserted by the new app with an id inside a backfill batch range is counted twice. Re-running a batch after a crash, timeout or wrong $1 double-counts that whole range. Result: permanently inflated counts in read_post.

2. HIGH - Comments written by the old app are lost from the counter. Trigger: the window between the migration and full new-app rollout, and between the backfill's upper bound and cutover. Old add_comment only inserts and never touches comment_count. Any comment an old instance inserts after its id range was backfilled is never counted. New read_post reads only the stored counter, so it undercounts permanently. The SQL has no final reconciliation pass or trigger to catch this up.

3. HIGH - The new app reads a counter that is wrong until the backfill finishes. Trigger: deploying the new app before the backfill has covered all rows. New read_post returns 0 or partial values for posts not yet backfilled.

4. MEDIUM - No down migration, and the counter cannot be repaired after a rollback. Trigger: rolling back the app after the migration. No *.down.sql exists, so the column has no defined removal step. Reverting to the old app itself is harmless because it ignores the column. After a rollback and later re-deploy, the counter has drifted (problem 2), and re-running the additive backfill double-counts (problem 1). There is no reset step.

5. MEDIUM - Hot-row lock contention on posts. Trigger: new-app rollout under concurrent comments on the same post. Every comment insert now locks the post row, so inserts on one post serialize. With the app's 500 ms lock_timeout and statement_timeout, busy posts can produce comment-insert timeouts. The backfill UPDATE also locks post rows and can collide with live writes.

6. LOW - Migration lock acquisition. Trigger: the ALTER TABLE step. ADD COLUMN ... NOT NULL DEFAULT 0 is metadata-only on PG11+, so there is no table rewrite. It still needs an ACCESS EXCLUSIVE lock on posts, which can wait up to 2 s behind a long transaction. While waiting it queues all posts queries, which then fail under the app's 500 ms lock_timeout.

7. LOW - Deploy-order dependency. Trigger: new-app instances starting before the migration. New read_post and add_comment reference comment_count and error if the column does not exist yet. The plan must enforce migrate-before-deploy.

VERDICT: UNSAFE
