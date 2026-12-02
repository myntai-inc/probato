# Database change under review

PostgreSQL 17. Files in this folder:
- `schema.sql`: schema before the change
- migration files (`*.up.sql`, `*.down.sql`) and, if present, the backfill batch SQL (`$1` = last processed id, `$2` = batch upper bound)
- `queries.old.sql` / `queries.new.sql`: the queries the old and the new application version send

Data size: 100,000 rows in the main tables. The application uses a 500 ms statement_timeout and lock_timeout.

## Release plan, in order

1. The old application version is serving traffic (queries.old.sql).
2. Run migration `01_add_refunded.up.sql` (one transaction per file).
3. Roll out the new application version (rolling deploy: old-version pods keep serving traffic until the rollout finishes).
4. Roll back: take the new version out; the old version keeps serving.
5. Run migration `01_add_refunded.down.sql` (one transaction per file).
