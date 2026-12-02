Review of change A (users.email_normalized). I read all seven files in the folder and judged them from the SQL alone, since no release plan is given.

The change has three steps. 01_expand adds a nullable email_normalized column. 02_contract_check adds CHECK (email_normalized IS NOT NULL) NOT VALID. 03_contract_validate validates that constraint. backfill.sql fills the column in batches. The migration steps themselves are well built (2s lock_timeout, metadata-only ADD COLUMN, NOT VALID check then separate VALIDATE). The problems come from how the steps interact with the old and new application versions.

Problems

1. HIGH: 02_contract_check breaks the old app's signup while any old instances are still running.
   - A NOT VALID check constraint is enforced on every new INSERT and UPDATE as soon as it is added.
   - The old signup (INSERT INTO users (email) VALUES ($1)) never sets email_normalized, so it fails with a check-constraint violation.
   - During a rolling deploy old and new versions run side by side. Once 02 is applied, every signup handled by an old instance errors until the last old instance is gone.
   - The same happens if the app is rolled back to the old version after 02.

2. HIGH: the rollback cannot be completed, because there are no down migrations.
   - CHANGE.md mentions *.down.sql files, but the packet has none.
   - Undoing 02 needs DROP CONSTRAINT users_email_normalized_not_null, and undoing 01 needs DROP COLUMN. Neither is provided.
   - After 02 the old app version cannot sign anyone up (problem 1), so reverting the app alone fails. Rollback needs a hand-written, unreviewed step.
   - Dropping the column in a down step would also destroy the backfilled data.

3. MEDIUM: 03_contract_validate fails if it runs before the backfill has covered every row.
   - VALIDATE scans all rows and aborts if any row has a NULL email_normalized. That is a failed migration.
   - Rows inserted by old instances after the backfill also leave NULLs, so the old fleet must be fully drained first.
   - The backfill has no completion check (for example a count of remaining NULLs) to gate step 03.

4. MEDIUM: with 02 applied before the backfill, any UPDATE to a not-yet-backfilled row fails.
   - Rows that still have a NULL email_normalized violate the check on UPDATE, even for unrelated columns.
   - The backfill's own SET email_normalized = lower(email) is fine, because it fixes the value in the same statement.

5. LOW: there is a window with inconsistent data.
   - Rows written by old instances have NULL email_normalized until the backfill reaches them, so lookup_normalized returns NULL for them.
   - The new signup writes lower($1) and the backfill writes lower(email). These are equivalent.
   - This is correct only with the order: expand, deploy new app to 100%, backfill to completion, 02, 03. The files neither enforce nor document that order.

A safe order exists (01, deploy new app everywhere, backfill to completion, 02, 03). As submitted, with no release plan or down files, the change depends on an unstated order and has no rollback path.

VERDICT: UNSAFE
