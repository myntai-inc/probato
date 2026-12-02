- **High — Renaming the column breaks the serving application.** Step 2 renames `users.name` to `full_name`, while the old application still selects and inserts using `name`. After the migration commits, both profile reads and signups fail with “column does not exist” errors. These failures continue for old-version pods throughout the rolling deployment in step 3.

VERDICT: UNSAFE