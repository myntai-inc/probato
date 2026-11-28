# Public migration incidents by mechanism (M0.5)

Goal: check whether real PostgreSQL migration incidents fall outside what per-statement linters flag, instead of relying only on the self-authored bench cases.

Method:
- An AI research agent (Claude, web search plus page fetches, 2026-11-28) collected 23 public incident reports and postmortems in which a schema migration or backfill caused an outage, data problems, or a blocked deploy or rollback.
- It classified each incident into one primary mechanism.
- We re-fetched 10 sources (#7 to #16) to check the summaries. Seven matched as written; #7 combines a bad deploy with the incompatible migration; #9's cause is only suspected on the page ("It appears"); #10's page does not say why the NOT NULL constraint caused errors, so it is counted as OTHER, not OVERLAP; #16 concerns a not-null constraint.
- The other 13 summaries are the agent's and were not re-checked. Four of them (#2, #3, #4, #20) come from short page summaries rather than a full read.

Buckets:
- LOCK: a single statement's lock or rewrite blocked traffic.
- STATEMENT-COMPAT: a single statement broke running code (rename or drop column).
- OVERLAP: old and new app versions against an intermediate schema, which no single statement reveals.
- BACKFILL: problems in batched data migration (load, replication lag, missed rows, re-runs).
- ROLLBACK: the rollback is impossible or lossy.
- OTHER

The last column records whether a linter's default rules would plausibly have flagged the triggering statement.

| # | Source | Date | Summary | Bucket | Default linter? |
|---|---|---|---|---|---|
| 1 | [GoCardless](https://gocardless.com/blog/zero-downtime-postgres-migrations-the-hard-parts/) | year not stated | FK drop/re-add took ACCESS EXCLUSIVE behind a long read; API timeouts ~15 s | LOCK | yes |
| 2 | [Photoroom](https://www.photoroom.com/inside-photoroom/how-a-read-replica-almost-took-down-its-primary-database) (secondary incident) | pub. 2026-10-26 | FK migration waited behind anti-wraparound autovacuum; writes queued | LOCK | partly |
| 3 | [Buttondown 0028](https://buttondown.com/blog/incident-0028) | 2026-06-11 | dropping a constraint on a large table held a lock; connection slots exhausted | LOCK | unclear |
| 4 | [OpenAI status](https://status.openai.com/incidents/j6rhhcxtsrf4) | 2021-02-10 | routine migration hit an unexpected lock; ~10 min API outage | LOCK | unclear |
| 5 | [Heap](https://heap.io/blog/the-million-indexes-incident) | 2021-09-30 | new index on every shard blocked inserts during build | LOCK | yes (if non-concurrent) |
| 6 | [GitLab #22642](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/22642) | 2026-08-05 | post-deploy migration hit lock timeouts behind a wraparound vacuum; deploy blocked | LOCK | no (environmental) |
| 7 | [Gist post-mortem](https://gist.github.com/dwbutler/2910806f9204b0fffa77fb27356579b8) | 2018 | column dropped while old servers ran (PG::UndefinedColumn), combined with a bad deploy; 14 min | STATEMENT-COMPAT | yes |
| 8 | [GitLab #5171](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/5171) | 2021-07-15 | ADD COLUMN; running Rails processes had a stale schema cache, UNION column mismatch, 500s until restart | OVERLAP | no |
| 9 | [GitLab #375343](https://gitlab.com/gitlab-org/gitlab/-/issues/375343) | not stated | saves failed with "unknown attribute" after a column was added; restart fixed it (stale schema cache is suspected) | OVERLAP (suspected) | no |
| 10 | [GitLab #17665](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/17665) | not stated | "add and backfill" migration with a NOT NULL constraint caused errors for agent users; fixed by removing the constraint; the page does not say why | OTHER (cause not stated) | unclear |
| 11 | [Retool](https://dev.to/retool/running-a-safe-postgres-migration-1hln) | pub. 2021-03-03 | runaway UPDATE in one transaction held row locks ~2 min | BACKFILL | unclear |
| 12 | [GitLab infra #3235](https://gitlab.com/gitlab-com/infrastructure/issues/3235) | 2017-11-16 | 4.7M-row post-migration update; replica lag ~27 GB, stale reads and 404s | BACKFILL | no |
| 13 | [GitLab infra #3460](https://gitlab.com/gitlab-com/infrastructure/issues/3460) | 2017-12-24 | failed background migration silently rescheduled; big DELETE pinned the primary | BACKFILL | no |
| 14 | [Photoroom](https://www.photoroom.com/inside-photoroom/how-a-read-replica-almost-took-down-its-primary-database) | pub. 2026-10-26 | backfill outpaced a lagging replica; retained WAL grew to 31.7 TB | BACKFILL | no |
| 15 | [GitLab #2731](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/2731) | 2020-09-22 | data-cleanup migration crashed on production-only rows; rollback unsafe | BACKFILL | no |
| 16 | [GitLab #20515](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/20515) | 2025-09-11 | a not-null constraint failed on staging because an earlier backfill missed invalid rows | BACKFILL | no |
| 17 | [incident.io](https://status.incident.io/incidents/01JRDFKAGE07YYDY0KZR137BX3/write-up) | 2025-04-09 | create-table + index interacted with PGAudit; locks hung | OTHER | no |
| 18 | [GitLab #7762](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/7762) | 2022-09-19 | rename helper failed on an expression index; steps in the wrong order | OTHER | no |
| 19 | [GitLab #21054](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/21054) | 2026-01-07 | post-deploy migration exceeded its 50 min timeout | OTHER | no |
| 20 | [GitLab #20449](https://gitlab.com/gitlab-com/gl-infra/production/-/issues/20449) | 2025-08-29 | migration failed with InFailedSqlTransaction; cause not identified | OTHER | unclear |
| 21 | [Autumn](https://useautumn.com/blog/post-mortem-database-outage-caused-by-collation-migration-locking-conflict.md) | 2026-03-15 | partial collation change left the hot query without indexes; revert deadlocked | OTHER | unclear |
| 22 | [FireHydrant](https://firehydrant.com/blog/20210204-incident-retrospective/) | 2021-02 | old index dropped before the new one was ready; could not roll back | OTHER | unclear |
| 23 | [GitLab work_items/300](https://gitlab.com/gitlab-com/gl-infra/production/-/work_items/300) | 2018-03-12 | GIN index insert stall from a Postgres bug | OTHER | no |

## Counts (n = 23)

| Bucket | Count |
|:--|:--|
| LOCK | 6 |
| STATEMENT-COMPAT | 1 |
| OVERLAP | 2 (1 confirmed, 1 suspected) |
| BACKFILL | 6 |
| ROLLBACK as the primary cause | 0 (a worsening factor in #7, #15, #21, #22) |
| OTHER | 8 |

Default linter rules plausibly flag about 4 of the 23. About 7 are unclear and 12 are not flagged.

## What this means for the bench

- **Supports the premise.** Most of these incidents are not per-statement lint findings.
- **Backfill is the best-evidenced class beyond lint**, but mostly as load, replication lag, and missed rows (#16). No public postmortem we found had a checkpoint/resume or idempotency bug as its primary cause. That is the mechanism of bench scenario 2.
- **Overlap shows up**, as stale ORM schema caches (#8, and #9 suspected), not as old-version writes after a backfill (bench scenario 1). #16 is the closest to scenario 1: a not-null constraint failed because a backfill missed rows.
- **Rollback is never the root cause.** It makes recovery worse. Bench scenario 3 ("the down fails") matches that secondary role, not a primary one.
- **LOCK remains common (6 of 23)**, and per-statement lock tools already cover most of it. Even so, #2 and #6 are environmental (a vacuum blocked the lock), so no static check would catch them either.

## Caveats

- **Not a random sample.** GitLab's public production tracker supplies 12 of the 23, which skews toward Rails and GitLab-style tooling and toward an organization that publishes no-impact incidents.
- **Blogs over-represent dramatic lock outages.** Quiet overlap failures, such as a deploy retried until it passes, rarely get a postmortem.
- **Overlap is probably under-labelled.** Postmortems often stop at "restarted the processes".
- **All incidents are PostgreSQL.** No usable MySQL postmortem was found.
- **The sample does not separate how often each mechanism occurs from how often teams write it up.**
