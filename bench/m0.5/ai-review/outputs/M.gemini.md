### Concrete Problems

1. **New application reads unbackfilled `comment_count` (Wrong data)**
   - **Severity:** High
   - **Triggered by:** Step 3 (and continuing through Step 4 until the backfill completes)
   - **What happens:** Step 2 ([01_add_counter.up.sql](packets/M/01_add_counter.up.sql#L11-L14)) adds `posts.comment_count` with `DEFAULT 0` and installs the `comments_count` `AFTER INSERT` trigger to count comments inserted after the migration, leaving all ~200,000 pre-existing comments (`id <= bound`) uncounted in `posts.comment_count`. However, the release plan rolls out the new application version in **Step 3**—which switches `read_post` in [queries.new.sql](packets/M/queries.new.sql#L5-L7) from `SELECT count(*) FROM comments` to reading `posts.comment_count` directly—**before** running the backfill job in **Step 4**. Throughout the entire Step 3 rollout and while Step 4 is processing batches of `comments.id`, every `read_post` query routed to a new-version pod returns wrong (severely undercounted) comment counts (`0` plus only comments inserted after Step 2, or partially backfilled counts during Step 4). Step 4 must complete before Step 3 begins.

2. **`backfill.sql` does not clamp the batch upper bound to `comment_count_backfill.bound` (Wrong data / double counting)**
   - **Severity:** Medium
   - **Triggered by:** Step 4 (on the final batch if `bound` is not a multiple of 10,000 and the runner passes `$2 = $1 + 10000` without clamping `$2` to `bound`)
   - **What happens:** Because `add_comment` traffic runs during Step 1 before Step 2 records `bound = coalesce(max(id), 0)`, `bound` will generally not be an exact multiple of the 10,000-id batch size, and additional comments with `id > bound` (already counted by the `comments_count` trigger) will exist by the time Step 4 runs. [backfill.sql](packets/M/backfill.sql#L3-L5) filters only by `WHERE id > $1 AND id <= $2` rather than `AND id <= (SELECT bound FROM comment_count_backfill)`. If the runner increments `$2` in fixed steps of 10,000 past `bound` on the last batch, comments with `bound < id <= $2` are counted both by the `AFTER INSERT` trigger and by the backfill batch, permanently inflating `posts.comment_count`.

VERDICT: UNSAFE
