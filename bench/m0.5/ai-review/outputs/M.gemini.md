### Production Problem

1. **Unbackfilled `comment_count` read by the new application version (Wrong data)**
   - **Severity:** High
   - **What happens:** In Step 2, [01_add_counter.up.sql](packets/M/01_add_counter.up.sql#L12-L15) adds `posts.comment_count` initialized to `0` (`DEFAULT 0`) and attaches an `AFTER INSERT` trigger on `comments` that only increments `comment_count` for new comments inserted after the migration (`id > bound`). None of the ~200,000 pre-existing comments are reflected in `posts.comment_count` until the backfill runs. Because Step 3 deploys the new application version ([queries.new.sql](packets/M/queries.new.sql#L5-L7)) *before* Step 4 executes [backfill.sql](packets/M/backfill.sql#L3-L11), `read_post` (`SELECT id, title, comment_count FROM posts WHERE id = $1`) immediately begins serving `0` (or only comments added after Step 2), and continues returning undercounted values throughout Step 4 until the final batch up to `bound` commits. Also, during Step 3's rolling deploy, old pods ([queries.old.sql](packets/M/queries.old.sql#L5-L7)) and new pods return inconsistent counts for the same post. The backfill job (Step 4) must complete before rolling out the new application version (Step 3).
   - **Triggered by:** Step 3 of the release plan in [CHANGE.md](packets/M/CHANGE.md#L14-L15) (and continuing through Step 4 until the backfill completes).

VERDICT: UNSAFE
