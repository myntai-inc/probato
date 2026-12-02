### Concrete Problems

1. **Rollback migration fails due to foreign key constraint violation**
   - **Severity:** High
   - **Triggering step:** Step 5 (Run migration [01_add_refunded.down.sql](packets/R/01_add_refunded.down.sql), using data written during Step 3)
   - **What happens:** In [schema.sql](packets/R/schema.sql#L5-L9), `orders.status` has a foreign key constraint `REFERENCES order_statuses (code)` (which defaults to `ON DELETE NO ACTION`). During Step 3, the new application version runs the `refund` query in [queries.new.sql](packets/R/queries.new.sql#L5-L7) (`UPDATE orders SET status = 'refunded' WHERE id = $1 AND status = 'paid'`), creating rows in `orders` that reference `order_statuses.code = 'refunded'`. When Step 5 runs `DELETE FROM order_statuses WHERE code = 'refunded';` in [01_add_refunded.down.sql](packets/R/01_add_refunded.down.sql#L5) without first updating or removing referencing rows in `orders`, PostgreSQL aborts the statement and transaction with a `foreign_key_violation` error (`Key (code)=(refunded) is still referenced from table "orders"`), preventing the database rollback from completing.

VERDICT: UNSAFE
