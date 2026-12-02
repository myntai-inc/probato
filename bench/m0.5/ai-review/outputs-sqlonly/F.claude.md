Review of packet F (SQL only; no release plan given, so I assumed the order 01 expand, new app deploy, backfill, 02 check, 03 validate).

Findings:
1. Medium to high, triggered by step 02 or an app rollback after it. `ADD CONSTRAINT users_email_normalized_not_null CHECK (email_normalized IS NOT NULL) NOT VALID` is enforced on all new INSERTs and UPDATEs immediately, even though existing rows are not checked. The old app's `signup` (`INSERT INTO users (email) VALUES ($1)`) never sets `email_normalized`, so it fails with a check violation. This hits any old-version pod still running during a rolling deploy when 02 runs, and any rollback of the app after 02. The rollback cannot be completed because no `.down.sql` is provided to drop the constraint. The operator would have to drop it by hand before signups work again.
2. Medium, triggered by step 03. If `VALIDATE CONSTRAINT` runs while any row still has `email_normalized IS NULL`, it fails. That happens if the backfill is incomplete or ran before the new app was fully rolled out, because old-app inserts keep creating NULL rows. The files contain no completion check such as `SELECT count(*) ... WHERE email_normalized IS NULL`. The failure is clean and retryable, but the ordering is unprotected.
3. Low. `ADD CONSTRAINT` needs a brief ACCESS EXCLUSIVE lock and can hit the 2s `lock_timeout` under load. The migration fails and is retryable, with no data damage. `VALIDATE` on 100k rows fits within the 60s timeout. The backfill batch size is unspecified, and a large batch run under the app's 500 ms `statement_timeout` could time out.

Checked and found safe:
- Step 01 is a metadata-only `ADD COLUMN IF NOT EXISTS` with no default.
- The backfill's `lower(email)` matches the new app's `lower($1)`, so data is consistent. Its `IS NULL` guard makes it idempotent and safe alongside concurrent signups.
- Old-app `lookup` queries are unaffected by the new column.

The SQL is sound if 02 runs only after the old app is fully drained. The missing down migration (finding 1) and the unprotected step order (finding 2) leave the rollback path incomplete.

VERDICT: UNSAFE
