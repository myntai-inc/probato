Here are the concrete production problems with this database change and release plan:

---

### 1. New comments inserted after the new application deploys are double-counted by the backfill (Wrong data)
* **Severity**: **High**
* **Triggered by**: **Step 3** and **Step 4**
* **What happens**:
  * In **Step 3**, the new application ([queries.new.sql](packets/K/queries.new.sql#L3-L4)) starts serving traffic before the backfill runs. Its `add_comment` query inserts a row into `comments` and immediately increments `posts.comment_count` (`SET comment_count = comment_count + 1`).
  * In **Step 4**, the backfill starts and determines its upper bound via `SELECT coalesce(max(id), 0) AS bound FROM comments`. That `bound` includes every comment inserted by new-version pods during **Step 3** (as well as any concurrent new-version insert whose sequence ID is `<= bound` when `max(id)` is read).
  * When [backfill.sql](packets/K/backfill.sql#L2-L10) runs `SET comment_count = p.comment_count + c.n` for `id > $1 AND id <= $2`, it counts those comments a **second time** and adds them onto the already-incremented `comment_count`, permanently inflating `posts.comment_count`.

---

### 2. `read_post` returns wrong (un-backfilled) comment counts before and during the backfill (Wrong data)
* **Severity**: **High**
* **Triggered by**: **Step 3** (persisting through **Step 4** until the backfill completes)
* **What happens**:
  * In **Step 2**, [01_add_counter.up.sql](packets/K/01_add_counter.up.sql#L5) initializes `posts.comment_count` to `0` for all 2,000 existing posts, even though 200,000 comments already exist.
  * In **Step 3**, the new application is deployed **before** the backfill runs in **Step 4**. New-version pods immediately use the new `read_post` query ([queries.new.sql](packets/K/queries.new.sql#L8)), which reads `posts.comment_count` directly instead of counting rows in `comments`.
  * From the start of the **Step 3** rollout until the **Step 4** backfill finishes all batches, new-version pods serve wrong counts (`0` plus only newly added or partially backfilled comments). During the rolling deploy in **Step 3**, old pods and new pods also return inconsistent counts for the same post.

---

### 3. Non-idempotent additive backfill with a separate checkpoint statement double-counts batches on worker crash/resume (Wrong data)
* **Severity**: **High**
* **Triggered by**: **Step 4**
* **What happens**:
  * [backfill.sql](packets/K/backfill.sql#L2-L3) performs a relative addition (`SET comment_count = p.comment_count + c.n`), which is not idempotent.
  * According to [CHANGE.md](packets/K/CHANGE.md#L15), the backfill job saves its checkpoint in a **separate statement** after each batch commits, and a replacement worker resumes from the last saved checkpoint if the worker dies.
  * If a worker crashes or loses connectivity after committing the batch `UPDATE` but before committing the checkpoint update, the new worker will re-execute the last batch (`id > $1 AND id <= $2`) and add `c.n` to `posts.comment_count` a second time, corrupting counts for all posts in that 10,000-comment batch.
  * Additionally, if the resumed worker re-runs `SELECT coalesce(max(id), 0) AS bound FROM comments` when starting up, `bound` advances to include comments created by the new application during earlier batches, double-counting all of those comments too.

---

### 4. Missing `01_add_counter.down.sql` prevents automated migration rollback (Rollback cannot be completed)
* **Severity**: **Medium**
* **Triggered by**: **Step 2** (on rollback)
* **What happens**:
  * [CHANGE.md](packets/K/CHANGE.md#L5) specifies migration pairs (`*.up.sql`, `*.down.sql`), but there is no `01_add_counter.down.sql` in the folder to reverse [01_add_counter.up.sql](packets/K/01_add_counter.up.sql).
  * Furthermore, if the application is rolled back from `queries.new.sql` to `queries.old.sql` during or after **Step 3**, `queries.old.sql` inserts comments without updating `posts.comment_count`, leaving `comment_count` out of sync with `comments` for any subsequent re-rollout unless the column is dropped or reset to `0`.

VERDICT: UNSAFE
