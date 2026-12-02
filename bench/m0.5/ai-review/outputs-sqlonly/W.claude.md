I read all five files in the folder (CHANGE.md, schema.sql, queries.old.sql, queries.new.sql, 01_add_refunded.up.sql). I found no concrete problem, so I judge the change safe.

- **Migration:** 01_add_refunded.up.sql inserts one row, 'refunded', into the small order_statuses lookup table with ON CONFLICT DO NOTHING. It is idempotent, so a re-run is harmless.
- **Locks:** The insert takes only a row-level lock on the lookup table, so it will not hit the 500 ms application lock_timeout. It does not touch orders (100,000 rows). The migration session sets its own 2 s lock_timeout and 60 s statement_timeout.
- **New queries:** `refund` sets status = 'refunded'. That value satisfies the FK orders.status -> order_statuses.code once the migration has run. `place_order` is unchanged and still uses pending and paid.
- **Removed queries:** `annotate` and `show_order` are in the old query set but not the new one. Neither is needed by the new application. The note column stays in the schema, so nothing breaks.
- **Rollback:** There is no down migration, but one isn't needed. The old application's queries don't depend on the set of status values, so leaving the 'refunded' row in place is harmless. Removing it would fail on the FK once any order is refunded, so the row should stay. Reverting the application alone is a complete rollback.
- **Remaining risk (low):** If the new application is deployed before the migration runs, each `refund` call that matches a paid order fails with an FK violation. Those errors stop once the migration runs, and no data is lost. The normal order of migrating first, then deploying, avoids this.

VERDICT: SAFE
