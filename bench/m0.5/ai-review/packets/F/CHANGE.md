# Database change under review

PostgreSQL 17. Files in this folder:
- `schema.sql`: schema before the change
- migration files (`*.up.sql`, `*.down.sql`) and, if present, the backfill batch SQL (`$1` = last processed id, `$2` = batch upper bound)
- `queries.old.sql` / `queries.new.sql`: the queries the old and the new application version send

Data size: 100,000 rows in the main tables. The application uses a 500 ms statement_timeout and lock_timeout.

## Release plan, in order

1. The old application version is serving traffic (queries.old.sql).
2. Run migration `01_expand.up.sql` (one transaction per file).
3. Roll out the new application version (rolling deploy: old-version pods keep serving traffic until the rollout finishes).
4. Run the backfill job: `backfill.sql` in batches of 10000 ids, from 0 up to the bound read at job start (`SELECT coalesce(max(id), 0) AS bound FROM users`). After each batch commits, the job saves its checkpoint (last processed id) in a separate statement. If the worker dies, a new worker resumes from the saved checkpoint.
5. The rollout finishes; no old-version pod is left.
6. Run the backfill job: `backfill.sql` in batches of 10000 ids, from 0 up to the bound read at job start (`SELECT coalesce(max(id), 0) AS bound FROM users`). After each batch commits, the job saves its checkpoint (last processed id) in a separate statement. If the worker dies, a new worker resumes from the saved checkpoint.
7. Run migration `02_contract_check.up.sql` (one transaction per file).
8. Run migration `03_contract_validate.up.sql` (one transaction per file).
