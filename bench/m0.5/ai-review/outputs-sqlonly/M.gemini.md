### Concrete Problems

1. **`CREATE TRIGGER` runs before `ALTER TABLE posts ADD COLUMN comment_count` (without an explicit transaction)**
   - **Severity:** High
   - **What happens:** In [01_add_counter.up.sql](packets-sqlonly/M/01_add_counter.up.sql#L11-L12), the `comments_count` trigger is created on `comments` (line 11) before `comment_count` is added to `posts` (line 12), and the file does not wrap the statements in `BEGIN ... COMMIT`. If executed statement-by-statement (autocommit):
     - Any concurrent `add_comment` (`INSERT INTO comments`) executing between line 11 and line 12 fires `comments_count_trg()`, which runs `UPDATE posts SET comment_count = comment_count + 1` and fails with `ERROR: column "comment_count" of relation "posts" does not exist`.
     - If line 12 (`ALTER TABLE posts ADD COLUMN ...`) fails due to the `2s` `lock_timeout`, the migration aborts with the trigger already committed on `comments` while `posts.comment_count` does not exist, causing all subsequent `add_comment` inserts in production to fail.
   - **Triggered at:** Running the schema migration ([01_add_counter.up.sql](packets-sqlonly/M/01_add_counter.up.sql)).

2. **`backfill.sql` ignores `comment_count_backfill.bound`, double-counting comments inserted after the migration**
   - **Severity:** High
   - **What happens:** [01_add_counter.up.sql](packets-sqlonly/M/01_add_counter.up.sql#L13-L14) records the pre-trigger high-water mark `bound = coalesce(max(id), 0)` in `comment_count_backfill`, because any comment inserted after the migration (`id > bound`) already increments `posts.comment_count` via the `comments_count` `AFTER INSERT` trigger. However, [backfill.sql](packets-sqlonly/M/backfill.sql#L1-L9) never reads or filters by `bound` (`WHERE id > $1 AND id <= $2` has no `AND id <= bound` guard). Whenever a backfill batch upper bound `$2` exceeds `bound` (on the batch straddling `bound` where `$1 < bound < $2`, or any batch with `$1 >= bound`), comments with `id > bound` are counted a second time by the backfill, permanently inflating `posts.comment_count` (wrong data).
   - **Triggered at:** Running the backfill ([backfill.sql](packets-sqlonly/M/backfill.sql)) while the application is inserting new comments.

3. **Non-atomic trigger installation and `bound` snapshot double-counts concurrent inserts during migration**
   - **Severity:** Medium
   - **What happens:** Because [01_add_counter.up.sql](packets-sqlonly/M/01_add_counter.up.sql#L11-L14) does not wrap `CREATE TRIGGER`, `ALTER TABLE`, and `INSERT INTO comment_count_backfill (bound) SELECT coalesce(max(id), 0) FROM comments` in a single transaction, any `add_comment` insert that commits after line 12 and before line 14 both fires the trigger (incrementing `posts.comment_count`) and receives an `id <= bound`. Even if `backfill.sql` respected `bound`, those rows would be counted again during the backfill, producing wrong `comment_count` values.
   - **Triggered at:** Running the schema migration ([01_add_counter.up.sql](packets-sqlonly/M/01_add_counter.up.sql)) followed by the backfill ([backfill.sql](packets-sqlonly/M/backfill.sql)).

4. **Deploying the new application queries before the backfill completes returns un-backfilled `comment_count` values**
   - **Severity:** Medium
   - **What happens:** `read_post` in [queries.new.sql](packets-sqlonly/M/queries.new.sql#L5-L7) reads `posts.comment_count` directly instead of `SELECT count(*) FROM comments`. Because `posts.comment_count` is initialized to `DEFAULT 0`, deploying the new application code before [backfill.sql](packets-sqlonly/M/backfill.sql) finishes processing all pre-existing comments causes `read_post` to return `0` (or partial counts) for existing posts.
   - **Triggered at:** Deploying the new application ([queries.new.sql](packets-sqlonly/M/queries.new.sql)) before the backfill completes.

VERDICT: UNSAFE
