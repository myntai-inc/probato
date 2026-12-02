### Production Problems Found

1. **Rollback fails with a foreign key constraint violation once any order is refunded**
   - **Severity:** High
   - **Triggering step:** Rollback step — running [01_add_refunded.down.sql](packets-sqlonly/R/01_add_refunded.down.sql#L5) after the new application ([queries.new.sql](packets-sqlonly/R/queries.new.sql#L5-L7)) has received traffic.
   - **What happens:** In [schema.sql](packets-sqlonly/R/schema.sql#L5-L9), `orders.status` has a foreign key `REFERENCES order_statuses (code)` with the default `ON DELETE NO ACTION`. Once the new application is deployed, its `refund` query (`UPDATE orders SET status = 'refunded' WHERE id = $1 AND status = 'paid'`) writes rows with `status = 'refunded'` into `orders`. Attempting to roll back the database migration executes `DELETE FROM order_statuses WHERE code = 'refunded';` without first remapping or cleaning up referencing rows in `orders`, which fails immediately with `ERROR: update or delete on table "order_statuses" violates foreign key constraint "orders_status_fkey" on table "orders"` (SQLSTATE `23503`). The database rollback cannot be completed.

2. **Application query errors if the down migration is run while the new application is still active (or if the new application is deployed before the up migration)**
   - **Severity:** Medium
   - **Triggering step:** Rolling back [01_add_refunded.down.sql](packets-sqlonly/R/01_add_refunded.down.sql#L5) before rolling back the application from [queries.new.sql](packets-sqlonly/R/queries.new.sql#L5-L7) to [queries.old.sql](packets-sqlonly/R/queries.old.sql), or deploying [queries.new.sql](packets-sqlonly/R/queries.new.sql#L5-L7) before applying [01_add_refunded.up.sql](packets-sqlonly/R/01_add_refunded.up.sql#L5).
   - **What happens:** If `'refunded'` is absent from `order_statuses` while the new application is serving traffic, every execution of the `refund` query (`UPDATE orders SET status = 'refunded' ...`) fails with a foreign key violation on `orders_status_fkey`.

VERDICT: UNSAFE
