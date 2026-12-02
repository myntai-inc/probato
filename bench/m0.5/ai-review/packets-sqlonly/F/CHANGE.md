# Database change under review

PostgreSQL 17. Files in this folder:
- `schema.sql`: schema before the change
- migration files (`*.up.sql`, `*.down.sql`) and, if present, the backfill batch SQL (`$1` = last processed id, `$2` = batch upper bound)
- `queries.old.sql` / `queries.new.sql`: the queries the old and the new application version send

Data size: 100,000 rows in the main tables. The application uses a 500 ms statement_timeout and lock_timeout.

No release plan is given: judge the change from the SQL alone, assuming a typical deployment.

Files in this packet:
- `schema.sql`
- `queries.old.sql`
- `queries.new.sql`
- `01_expand.up.sql`
- `02_contract_check.up.sql`
- `03_contract_validate.up.sql`
- `backfill.sql`
