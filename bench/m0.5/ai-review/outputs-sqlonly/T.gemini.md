### Concrete Production Problems

1. **Non-concurrent `CREATE INDEX` locks the `events` table against writes, causing application query timeouts**
   - **Severity:** High
   - **What happens:** [01_add_index.up.sql](packets-sqlonly/T/01_add_index.up.sql#L5) executes `CREATE INDEX IF NOT EXISTS events_payload_idx ON events (payload, kind);` without `CONCURRENTLY`. Standard `CREATE INDEX` acquires a `SHARE` lock on `events` for the entire duration of the index build across 2,000,000 rows, which blocks `ROW EXCLUSIVE` locks required by `INSERT INTO events` in [queries.old.sql](packets-sqlonly/T/queries.old.sql#L3) and [queries.new.sql](packets-sqlonly/T/queries.new.sql#L3). Because scanning and sorting 2,000,000 rows takes much longer than the application's 500 ms `lock_timeout` and `statement_timeout`, concurrent application `INSERT` queries fail with lock/statement timeout errors while the index is being built. (Conversely, if ongoing transactions prevent the migration from acquiring the `SHARE` lock within its `2s` `lock_timeout`, the migration itself fails.)
   - **Triggering step:** Executing the forward migration ([01_add_index.up.sql](packets-sqlonly/T/01_add_index.up.sql)) while the old or new application version is serving traffic.

2. **Missing down migration (`01_add_index.down.sql`) prevents rollback completion**
   - **Severity:** High
   - **What happens:** No `01_add_index.down.sql` (or any `*.down.sql` file) is present to drop `events_payload_idx` (ideally via `DROP INDEX CONCURRENTLY IF EXISTS events_payload_idx;`). If the release must be rolled back after or during migration, automated rollback fails because there is no down migration script to execute.
   - **Triggering step:** Rolling back the database migration step.

3. **B-tree index on unbounded `text` column (`payload`) can fail on large payloads**
   - **Severity:** Medium
   - **What happens:** In [schema.sql](packets-sqlonly/T/schema.sql#L5), `payload` is an unbounded `text` column. PostgreSQL B-tree index tuples have a hard maximum size of ~2,704 bytes (after compression). If any existing row among the 2,000,000 rows has a `payload` exceeding that limit, `CREATE INDEX` fails mid-migration with `index row size ... exceeds btree version 4 maximum 2704`. Even if the migration succeeds on existing rows, future `INSERT INTO events` statements with large `payload` values—which previously succeeded without an index—will fail with an application query error.
   - **Triggering step:** Executing the forward migration ([01_add_index.up.sql](packets-sqlonly/T/01_add_index.up.sql)) if large payloads already exist, or normal application `INSERT` execution after the migration completes.

VERDICT: UNSAFE
