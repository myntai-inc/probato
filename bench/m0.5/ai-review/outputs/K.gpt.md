- **High — New readers see incomplete counts.** Step 2 initializes every `comment_count` to zero. Step 3 switches new pods to reading that value before step 4 backfills existing comments. Old pods also insert comments without updating the counter during the rolling deploy. New readers therefore receive incorrect counts until backfill reaches those comments (`01_add_counter.up.sql`, `queries.old.sql`, `queries.new.sql`).

- **High — Backfill double-counts new-version writes.** During step 3 and before step 4 captures its bound, new pods insert comments and increment their posts’ counters. Those comments are also within the backfill range, so `backfill.sql` adds them again. The resulting inflated counts persist after backfill completes.

- **High — Restarting the backfill can permanently inflate counts.** In step 4, a batch commits before its checkpoint is saved. If the worker dies between those operations, its replacement repeats the committed batch. Because `backfill.sql` adds to the existing counter, every comment in the repeated batch is counted again.

VERDICT: UNSAFE