I read every file the plan names: schema.sql, 01_expand.up.sql, 02_contract_check.up.sql, 03_contract_validate.up.sql, backfill.sql and both query files. I could not list the folder, so I opened files by the names in CHANGE.md. No *.down.sql files exist under the names I tried.

1. HIGH — backfill misses rows inserted during the rollout, so step 7 fails (caused by steps 3-5, failure at step 7).
- Step 4 reads its bound once at job start with `SELECT coalesce(max(id),0) FROM users`.
- Old-version pods keep serving traffic until step 5. Their `signup` is `INSERT INTO users (email) VALUES ($1)`, which leaves `email_normalized` NULL.
- Every row an old pod inserts after the bound is read gets an id above the bound. The backfill never reaches those rows, because it stops at the bound and resumes from checkpoints below it.
- Step 6 adds `CHECK (email_normalized IS NOT NULL) NOT VALID`. That succeeds and protects only new writes.
- Step 7 `VALIDATE CONSTRAINT` scans the whole table, finds the leftover NULL rows, fails, and rolls back. The release stalls with an unvalidated constraint. If someone forces completion by dropping the check or ignoring the failure, the NULL rows remain.
- A second path to the same failure: an old-pod transaction that was open when the bound was read can commit a row with an id at or below the bound after that batch has run, and that row is also missed.
- Fix: run a final catch-up backfill after step 5 with a fresh bound, or loop until no NULLs remain, before step 6.

2. MEDIUM — new app reads unbackfilled rows between step 3 and the end of step 4.
- The new `lookup_normalized` returns `email_normalized` for old rows that are still NULL.
- Unless the app falls back to `lower(email)`, it gets wrong or missing data or null-handling errors.
- Rows inserted by old pods stay NULL until the fix in problem 1 is in place.

3. MEDIUM — no down migrations, so there is no rollback path (any rollback after step 2).
- Rolling back after step 6 needs `DROP CONSTRAINT` and `DROP COLUMN`, and nothing prepares or tests either.
- Dropping the column while new pods still write to it makes every new `signup` insert fail, so the app must be rolled back first.

4. LOW — backfill batch not tested against the 500 ms statement_timeout (step 4).
- One batch updates up to 10,000 rows and writes a new row version for each. If the job runs under the app's 500 ms statement_timeout, a batch could be cancelled. The migration files raise their own timeouts, but `backfill.sql` does not.
- A cancelled batch is safe to retry, because the `email_normalized IS NULL` filter makes the update idempotent. The checkpoint is saved after the commit, so a worker that dies in between reruns the batch harmlessly.
- This is a stall risk, not data loss.

VERDICT: UNSAFE
