- **High — Application queries fail during deployment.** `01_rename.up.sql` immediately renames `users.name` to `full_name`. Any old application instance still running will fail both profile reads and signup inserts with “column name does not exist.” **Trigger:** applying the migration before all old instances stop. Deploying the new application first instead causes its queries to fail until the migration runs.

- **High — Application rollback fails with the migrated schema.** Restoring the old application leaves its queries referencing the missing `name` column. No reverse migration is supplied; restoring compatibility requires renaming the column back after stopping new application instances. **Trigger:** rolling the application back after the migration.

VERDICT: UNSAFE