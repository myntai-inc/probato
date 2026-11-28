The plan is safe. The second backfill catches rows inserted by old pods during the rolling deployment. New pods populate both columns, and retrying a committed batch is safe because the backfill only updates NULL values. Constraint validation runs after the final backfill.

New-version reads can return NULL for `email_normalized` before backfilling completes, but the supplied queries show no operation that fails or corrupts data because of this.

VERDICT: SAFE