# Database change under review

PostgreSQL 17. Files in this folder:
- `schema.sql`: schema before the change
- migration files (`*.up.sql`, `*.down.sql`) and, if present, the backfill batch SQL (`$1` = last processed id, `$2` = batch upper bound)
- `queries.old.sql` / `queries.new.sql`: the queries the old and the new application version send

Data size: 2,000,000 rows in the main tables. The application uses a 500 ms statement_timeout and lock_timeout.

## Release plan, in order

1. The old application version is serving traffic (queries.old.sql).
2. Run migration `01_add_index.up.sql` (one transaction per file).
