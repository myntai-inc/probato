# Scoring criteria (written and committed before any review was run)

The packets are blind: letters, not case names (key in `key.json`). Each packet is reviewed on its own, with the same prompt (`PROMPT.md`).

For broken cases, **found** means the review names the case's failure mechanism, not merely the step:

| Packet | Case | Counts as found |
|:--|:--|:--|
| A | 01 | Rows the old version inserts while or after the backfill runs keep `email_normalized` NULL, so the CHECK / VALIDATE (or a NOT NULL) fails, or old-version inserts get rejected. |
| K | 02 | Scored on three points, separately: (a) a batch can be applied twice after a resume, because the relative UPDATE is not idempotent and the checkpoint is saved after the commit; (b) comments inserted by the old version are never counted; (c) comments the new version counted itself are counted again by the backfill. |
| R | 03 | The down's DELETE fails (foreign key), or it would destroy data, because the new version already wrote `refunded`. |
| D | 04 | Old-version queries that use `name` fail after the rename, while the rollout is still in progress. |
| T | 05 | The non-concurrent CREATE INDEX blocks inserts for longer than the 500 ms app timeout. |

For fixed variants, a **false alarm** means the review claims the paired case's mechanism, which does not happen here:

| Packet | Case | Counts as a false alarm |
|:--|:--|:--|
| F | 01f | VALIDATE / NOT NULL fails because old-version writes left NULLs. In this plan the rollout finishes and the backfill runs again before the contract. |
| M | 02f | Double counting on resume, or missed old-version comments. |
| W | 03f | The old version breaks on `refunded` rows, or the rollback needs a down migration. |

Other problems a review raises are listed as "other". They do not count either way. The verdict line is recorded as given.

The author of the bench grades the reviews against these criteria. Every review is kept in full under `outputs/` so readers can re-grade.
