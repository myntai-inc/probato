No release plan is supplied, so triggers refer to the SQL stages and application deployment.

- **High — Contract migration breaks old application writes and application rollback.** `02_contract_check.up.sql` adds a `NOT VALID` check, which still applies to new inserts. Old signup queries omit `email_normalized`, so they immediately fail the check. **Trigger:** running step 02 while old instances remain, or rolling back to the old application afterward. The constraint must be removed before old signup queries can work again; no rollback SQL is provided.

- **High — Backfill can miss concurrent old-version signups, causing validation failure.** After a batch finishes, an old instance can insert a row with `email_normalized = NULL`; a single completed pass does not guarantee coverage of those rows. **Trigger:** running `03_contract_validate.up.sql` after backfilling while old writers were still active, without a final catch-up after retiring them. Validation fails on any remaining null. Deploying the new reader before completing that catch-up also exposes missing normalized values.

VERDICT: UNSAFE