### Concrete Problems

#### 1. Unavoidable data corruption in `posts.comment_count` (undercounting or double-counting) due to race between live `add_comment` writes and `backfill.sql`
- **Severity:** High
- **What happens:** Because `queries.old.sql` inserts into `comments` without updating `posts.comment_count`, `queries.new.sql` increments `posts.comment_count = comment_count + 1` on insert, and [backfill.sql](packets-sqlonly/K/backfill.sql#L1-L9) adds `count(*)` over `comments.id` ranges (`SET comment_count = p.comment_count + c.n`), no deployment ordering produces accurate counts under live traffic:
  - **If `backfill.sql` runs before `queries.new.sql` is deployed:** Any comment inserted by [queries.old.sql](packets-sqlonly/K/queries.old.sql#L3) after the backfill's last processed `comments.id` (including during the rolling deployment before all old app instances are stopped) is never added to `posts.comment_count`, resulting in permanent **undercounting** (lost counts).
  - **If `backfill.sql` runs during or after `queries.new.sql` is deployed:** Each comment inserted by [queries.new.sql](packets-sqlonly/K/queries.new.sql#L3-L4) immediately increments `posts.comment_count` by `1` and receives a new `comments.id`. When `backfill.sql` scans batches covering those new `comments.id` values, it adds `c.n` to `posts.comment_count` a second time, resulting in permanent **double-counting**.
  - **During a rolling deployment:** Old and new application instances insert into `comments` concurrently, interleaving `comments.id` values that have and have not incremented `posts.comment_count`. Consequently, no `comments.id` cutoff for `backfill.sql` can separate uncounted rows from already-counted rows.
- **Triggered by:** Running [backfill.sql](packets-sqlonly/K/backfill.sql) and deploying the new application ([queries.new.sql](packets-sqlonly/K/queries.new.sql)) in either order while `add_comment` traffic is active.

---

#### 2. `read_post` serves unbackfilled (`0` or partial) comment counts if the application is deployed before backfill completes
- **Severity:** High
- **What happens:** [queries.new.sql](packets-sqlonly/K/queries.new.sql#L3-L8) couples switching writes (`add_comment` incrementing `comment_count`) with switching reads (`read_post` reading `posts.comment_count` instead of `SELECT count(*) FROM comments`). After [01_add_counter.up.sql](packets-sqlonly/K/01_add_counter.up.sql#L5) runs, all existing posts have `comment_count = 0`. If `queries.new.sql` is deployed before `backfill.sql` finishes, `read_post` immediately returns `0` (or incomplete counts) for posts that have up to 200,000 existing comments.
- **Triggered by:** Deploying the new application ([queries.new.sql](packets-sqlonly/K/queries.new.sql)) before [backfill.sql](packets-sqlonly/K/backfill.sql) has completed across all rows.

---

#### 3. Non-idempotent backfill causes silent double-counting on batch retry or re-run, and app rollback invalidates backfilled counts
- **Severity:** Medium
- **What happens:**
  - [backfill.sql](packets-sqlonly/K/backfill.sql#L1-L2) performs an additive increment (`SET comment_count = p.comment_count + c.n`) rather than an idempotent computation. Retrying a batch or restarting the backfill after a transient failure adds `c.n` again, permanently inflating `posts.comment_count`.
  - If the application is rolled back from `queries.new.sql` to `queries.old.sql`, comments inserted while on `queries.old.sql` stop updating `posts.comment_count`, leaving `posts.comment_count` corrupted for any subsequent roll-forward unless all counters are zeroed out and re-backfilled. Furthermore, no `01_add_counter.down.sql` migration is provided for schema rollback.
- **Triggered by:** Retrying/re-running a batch in the [backfill.sql](packets-sqlonly/K/backfill.sql) step, or rolling back the application from [queries.new.sql](packets-sqlonly/K/queries.new.sql) to [queries.old.sql](packets-sqlonly/K/queries.old.sql).

VERDICT: UNSAFE
