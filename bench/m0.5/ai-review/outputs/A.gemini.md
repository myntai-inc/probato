### Problems Found

1. **Backfill runs before old application pods are drained, causing un-backfilled `NULL` rows and a failed constraint validation migration**
   - **Severity:** High
   - **What happens:** In Step 4, the backfill job runs while the rolling deploy from Step 3 is still in progress (old-version pods are not completely removed until Step 5). Old-version pods continue executing `INSERT INTO users (email) VALUES ($1)` (`queries.old.sql`), which inserts rows with `email_normalized = NULL`.
     - Any row inserted by an old-version pod after the backfill snapshots `SELECT coalesce(max(id), 0) AS bound FROM users` at the start of Step 4 (or after the backfill finishes in Step 4, before Step 5 completes) receives an `id > bound` and is never processed by `backfill.sql`.
     - Any in-flight insert from an old-version pod that allocated an `id <= bound` before a batch ran but committed after that batch processed its ID range is likewise missed.
     When `03_contract_validate.up.sql` runs `ALTER TABLE users VALIDATE CONSTRAINT users_email_normalized_not_null;` in Step 7, PostgreSQL scans the table, encounters those rows where `email_normalized IS NULL`, and aborts the migration with a check constraint violation.
   - **Triggered by:** Step 4 (running the backfill before Step 5 finishes draining old-version pods) and Step 7 (running `03_contract_validate.up.sql`, which fails validation).

2. **New application version reads `NULL` for `email_normalized` (wrong/incomplete data)**
   - **Severity:** Medium
   - **What happens:** `queries.new.sql` (`lookup_normalized`) selects `email_normalized` starting in Step 3 before the backfill in Step 4 has populated existing rows, and continues to receive `email_normalized = NULL` permanently after Step 5 for any rows inserted by old-version pods that were missed by the Step 4 backfill (`id > bound` or late-committing old-pod inserts).
   - **Triggered by:** Step 3 (new pods reading `email_normalized` before backfill completes) and Step 4 / Step 5 (old pods inserting `email_normalized = NULL` rows after the backfill's `bound` snapshot).

VERDICT: UNSAFE
