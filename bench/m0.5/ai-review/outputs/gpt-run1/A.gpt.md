- **High — Backfill can miss old-version signups, causing validation to fail.** Step 4 runs while old pods still insert only `email`, leaving `email_normalized` NULL. Inserts above the captured upper bound are never backfilled; an insert that commits after its batch was processed can also be missed. Step 5 does not repair these rows. Step 6’s `NOT VALID` check permits existing NULLs to remain, so **step 7 fails** when it validates them.

- **Medium — New queries expose incomplete normalized data.** At **step 3**, existing rows still have NULL `email_normalized`. `queries.new.sql` selects that column directly, without a `lower(email)` fallback. Until backfilled, these lookups return NULL instead of the normalized email; rows missed by the race above remain incorrect.

VERDICT: UNSAFE