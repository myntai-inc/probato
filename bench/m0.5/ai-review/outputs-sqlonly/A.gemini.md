I reviewed [CHANGE.md](packets-sqlonly/A/CHANGE.md), [schema.sql](packets-sqlonly/A/schema.sql), [01_expand.up.sql](packets-sqlonly/A/01_expand.up.sql), [backfill.sql](packets-sqlonly/A/backfill.sql), [queries.old.sql](packets-sqlonly/A/queries.old.sql), and [queries.new.sql](packets-sqlonly/A/queries.new.sql).

The plan is safe:
- **Migration safety ([01_expand.up.sql](packets-sqlonly/A/01_expand.up.sql))**: Adding the nullable `email_normalized text` column without a default is an instant metadata-only operation in PostgreSQL 17 with explicit `lock_timeout` (`2s`) and `statement_timeout` (`60s`).
- **Application query compatibility ([queries.old.sql](packets-sqlonly/A/queries.old.sql), [queries.new.sql](packets-sqlonly/A/queries.new.sql))**: Both old and new queries use primary-key lookups (`WHERE id = $1`) and explicit column lists. Because `email_normalized` is nullable, old application inserts (`INSERT INTO users (email)`) and new application dual-writes (`INSERT INTO users (email, email_normalized)`) can run concurrently without errors.
- **Backfill & data integrity ([backfill.sql](packets-sqlonly/A/backfill.sql))**: The batch update filters by the indexed primary key range (`id > $1 AND id <= $2`) and `email_normalized IS NULL`, avoiding full-table locks and unnecessary updates.
- **Rollback safety**: Because the new application continues writing `email` and `email_normalized` remains nullable, rolling back the application to the old version succeeds without query errors or lost `email` data.

VERDICT: SAFE
