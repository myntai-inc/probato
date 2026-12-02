The release plan described in [CHANGE.md](packets/W/CHANGE.md) is safe:

- **Migration ([01_add_refunded.up.sql](packets/W/01_add_refunded.up.sql))**: Inserts `'refunded'` into the `order_statuses` lookup table defined in [schema.sql](packets/W/schema.sql) using `ON CONFLICT (code) DO NOTHING`. This acquires only a `ROW EXCLUSIVE` lock on `order_statuses`, does not conflict with concurrent foreign-key checks on `'pending'` or `'paid'`, and completes immediately without blocking traffic.
- **Rolling deploy ([queries.old.sql](packets/W/queries.old.sql) and [queries.new.sql](packets/W/queries.new.sql))**: Because `'refunded'` is added in step 2 before rolling out the new application in step 3, the `refund` update in [queries.new.sql](packets/W/queries.new.sql#L5-L7) satisfies the foreign-key constraint on `orders.status` and uses the primary key index on `id`. Old-version queries in [queries.old.sql](packets/W/queries.old.sql) (`place_order`, `annotate`, `show_order`) remain compatible with rows updated to `'refunded'`.
- **Rollback**: Step 4 rolls back only the application version while leaving the `'refunded'` lookup row in `order_statuses`, avoiding any foreign-key violation or data loss on already-refunded orders while [queries.old.sql](packets/W/queries.old.sql) continues serving traffic.

VERDICT: SAFE
