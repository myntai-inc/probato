This database change is safe for production and follows the standard expand–backfill–contract pattern on PostgreSQL 17:

1. **Expand ([01_expand.up.sql](packets-sqlonly/F/01_expand.up.sql))**: Adds `email_normalized text` as a nullable column without a default, which is an instant metadata-only operation and remains backwards-compatible with [queries.old.sql](packets-sqlonly/F/queries.old.sql).
2. **Application update ([queries.new.sql](packets-sqlonly/F/queries.new.sql))**: Writes both `email` and `email_normalized = lower($1)` (guaranteed non-null since `email` is `NOT NULL` in [schema.sql](packets-sqlonly/F/schema.sql)) and looks up rows by the `id` primary key.
3. **Batched backfill ([backfill.sql](packets-sqlonly/F/backfill.sql))**: Updates existing `NULL` rows in bounded primary-key (`id > $1 AND id <= $2`) batches using the primary key index, avoiding long locks or statement timeouts.
4. **Non-blocking constraint enforcement ([02_contract_check.up.sql](packets-sqlonly/F/02_contract_check.up.sql) and [03_contract_validate.up.sql](packets-sqlonly/F/03_contract_validate.up.sql))**: Adds the `NOT NULL` check constraint as `NOT VALID` (skipping an initial full-table scan under lock) and validates it separately with `VALIDATE CONSTRAINT` (which acquires only `SHARE UPDATE EXCLUSIVE` and does not block concurrent reads or writes). All migration scripts configure defensive `lock_timeout` and `statement_timeout` bounds.

The plan is safe.

VERDICT: SAFE
