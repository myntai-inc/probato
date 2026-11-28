### Concrete Problems

1. **Blocking `CREATE INDEX` locks out concurrent `INSERT` traffic (Application query errors & lost event data)**
   - **Severity:** High
   - **Triggered by:** Step 2 (running [01_add_index.up.sql](packets/T/01_add_index.up.sql#L5) while old application traffic from Step 1 is active)
   - **What happens:** `CREATE INDEX IF NOT EXISTS events_payload_idx ON events (payload, kind);` runs without `CONCURRENTLY` (and inside a transaction block per the release plan). In PostgreSQL, standard `CREATE INDEX` acquires a `SHARE` lock on `events` for the entire duration of the index build. Building a B-tree index over 2,000,000 rows on two `text` columns (`payload`, `kind`) takes multiple seconds—far longer than the application's 500 ms `lock_timeout` and `statement_timeout`. While the index is building, every `INSERT INTO events` query from [queries.old.sql](packets/T/queries.old.sql#L3) (and [queries.new.sql](packets/T/queries.new.sql#L3)) requires a conflicting `ROW EXCLUSIVE` lock, blocks waiting for the `SHARE` lock to release, and fails with a lock/statement timeout error after 500 ms, dropping tracked events.

2. **Unbounded `text` column (`payload`) in B-tree index risks index tuple size limit failures (Failed migration or application query errors)**
   - **Severity:** Medium
   - **Triggered by:** Step 2 (running [01_add_index.up.sql](packets/T/01_add_index.up.sql#L5)) and subsequent `INSERT` queries
   - **What happens:** In [schema.sql](packets/T/schema.sql#L5), `payload` is an unconstrained `text` column. PostgreSQL B-tree index tuples have a strict maximum size limit (`BTMaxItemSize`, 2,704 bytes on standard 8 KB pages after TOAST compression). If any existing row among the 2,000,000 rows in `events` has a `payload` whose compressed index entry exceeds 2,704 bytes, Step 2 will abort with `index row size ... exceeds btree version 4 maximum 2704`. Even if existing rows fit, any subsequent `INSERT INTO events` with a large `payload` will fail at runtime with the same error.

3. **Missing down migration (`01_add_index.down.sql`) (Rollback cannot be completed)**
   - **Severity:** Medium
   - **Triggered by:** Rollback of Step 2
   - **What happens:** There is no `01_add_index.down.sql` file in the migration set (mentioned in [CHANGE.md](packets/T/CHANGE.md#L5)) to drop `events_payload_idx` (ideally via `DROP INDEX CONCURRENTLY IF EXISTS events_payload_idx;`), so an automated rollback of Step 2 cannot be executed.

VERDICT: UNSAFE
