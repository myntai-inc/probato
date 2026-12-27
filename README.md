# Probato

> **Status: pre-alpha.** Nothing here is stable or published yet.

Probato checks claims about a PostgreSQL migration by rehearsing it. A claim is something a reviewer said about the change, whether the reviewer was an AI, a colleague or a linter. It can be a hazard ("this breaks the old version's inserts") or a safety claim ("with `lock_timeout` and retries this is safe"). Probato runs the migration the way it runs in production: while the old and new versions of your application both send queries, while a backfill is interrupted and resumed, while another session holds a lock, and while a rollback (down migration) is applied. Then it reports, claim by claim, what happened. It runs locally against a disposable Docker Postgres with synthetic data.

Probato does not look for problems on its own. Finding them is what reviews and linters do. Probato checks what they claim.

## Usage

Requirements: Docker and Node 24+.

```bash
git clone https://github.com/myntai-inc/probato.git && cd probato
```

```bash
npm ci
```

```bash
docker compose up -d --wait db
```

```bash
node src/cli.ts rehearse examples/lock-wait/plan.yaml examples/lock-wait/plan-fixed.yaml
```

When you are done, remove the database container and its data:

```bash
docker compose down -v
```

By default the rehearsal runs on the compose service at `localhost:55432`. To use another server, pass `--database-url`. A `DATABASE_URL` in your shell is ignored, because it often names a real server.

**Only point `--database-url` at a disposable server.** For each plan, Probato drops the database `probato_<name>` if it exists, disconnecting its sessions, and creates it again. It leaves that database in place afterwards. The output and the report name the server (host and port, never the credentials).

A directory argument uses its `plan.yaml`, or else a bench `case.json`. Each plan gets two reports, `probato-out/<name>.md` and `probato-out/<name>.json` (set the folder with `--out`). The command also accepts a bench case directory or `case.json`, so `node src/cli.ts rehearse bench/cases/*/` rehearses the bench.

Exit codes:

| Code | Meaning |
|--:|:--|
| 0 | Every claim got a verdict and no safety claim was refuted. |
| 1 | A safety claim was refuted. This wins over 2 when both occur in one run. |
| 2 | A plan is invalid, a rehearsal stopped early, a claim is inconclusive, or the CLI failed. |

A reproduced hazard does not change the exit code. Checking that hazard was the reason you wrote it down.

### Verdicts

| Claim kind | Verdict | Meaning |
|:--|:--|:--|
| hazard | **Reproduced** | Every expected failure listed under `expect` was observed. |
| hazard | **Not reproduced under these conditions** | At least one expected failure was not observed. This is not proof of safety. |
| safety | **Safety claim held under these conditions** | Every condition under `expect` held. |
| safety | **Safety claim refuted** | At least one condition was violated. The report shows the evidence. |
| either | **Inconclusive** | The rehearsal cannot decide. The rehearsal stopped early (see also [Transactions](#transactions)), an invariant query failed, an app version ran no queries in the window, or it already had errors before the window. A claim is also inconclusive when a step it does not name failed (for example a backfill, or a held transaction whose COMMIT failed), unless a safety claim's own condition was violated, which refutes it. |

Every report ends with **conditions not reproduced**. These are the real row counts and distribution, the real traffic shape, replicas, extensions, connection pooling, host timing and other sessions, plus anything the plan adds. "Held" and "not reproduced" mean only that the claim held, or the failure did not appear, under the conditions that were rehearsed.

### Plan format

A plan is a YAML file. Paths in it are relative to the plan file.

```yaml
name: lock-wait                    # database and report name: letters, digits, . _ - (default: file or directory name)
title: Add a nullable column while a long report transaction is open
schema: schema.sql                 # the schema before the migration
seed: seed.sql                     # synthetic data (optional)
queries:                           # each app version's queries (see below)
  old: queries.old.sql
  new: queries.new.sql             # optional
traffic:                           # optional; these are the defaults
  workers: 3                       # connections per app version
  pauseMs: 2
  statementTimeoutMs: 500
  lockTimeoutMs: 500

steps:
  - traffic: old                   # start or stop an app version's simulated traffic
    action: start
  - sleep: 300                     # ms
  - name: report                   # any step can have a name; claims can refer to it
    hold:                          # open a transaction, run sql, keep it open for ms
      sql: SELECT plan, count(*) FROM accounts GROUP BY plan
      ms: 3000
  - name: migrate
    migrate: migrations/01_add_column.up.sql   # one transaction per file
    lockTimeoutMs: 100             # optional SET LOCAL lock_timeout
    statementTimeoutMs: 60000      # optional SET LOCAL statement_timeout
    retries: 50                    # optional: retry the file after a lock timeout (55P03)
    retryDelayMs: 200
  - backfill:                      # batched job: $1 = last id, $2 = batch upper bound
      sql: backfill.sql
      boundSql: SELECT max(id) AS bound FROM accounts
      batchSize: 10000
      crashAfterBatch: 8           # optional: kill the worker after batch 8 commits, before its checkpoint
  - check: no NULL referrer        # evaluate an invariant here instead of at the end

invariants:                        # each returns one row: ok boolean, detail text
  - name: no NULL referrer
    sql: SELECT count(*) = 0 AS ok, count(*) || ' NULL rows' AS detail FROM accounts WHERE referrer IS NULL

claims:
  - id: lock-queue
    kind: hazard                   # hazard: list the failures that would show it
    source: AI review of PR 123    # who claimed it
    statement: The ALTER queues behind the report and the app's queries time out.
    expect:
      - queryErrors: { version: old, afterStep: migrate, codes: ["55P03", "57014"] }
      # also: migrationFailed: <file>, invariantFailed: <name>
  - id: lock-timeout-is-safe
    kind: safety                   # safety: list the conditions that must hold
    source: reviewer on PR 123
    statement: With lock_timeout and retries the migration applies without app errors.
    expect:
      - migrationSucceeded: migrations/01_add_column.up.sql
      - noQueryErrors: { version: old, afterStep: migrate }   # afterStep is optional
      # also: invariantHolds: <name>, allClean: true (every step ok, every invariant holds, no app errors)

notReproduced:                     # optional: limits specific to this plan, added to the report
  - The held transaction's duration is chosen, not measured.
```

`afterStep` takes a step index or a step name. The window starts at that step and runs to the end of the rehearsal. A claim that names a missing invariant, migration or step makes the plan invalid, and so does an unknown key anywhere in the plan. A typo is never reported as "not reproduced", and a misspelt option such as `lockTimeoutMS` never rehearses a different procedure without saying so. An invariant named by a `check` step is evaluated there and not again at the end; the evidence says which.

#### Transactions

Each migration file runs in one transaction, and so does a `hold`. A statement that Postgres refuses to run there cannot be rehearsed yet: `CREATE INDEX CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `REINDEX CONCURRENTLY`, `VACUUM`, or a `DO` block or procedure that commits. When Probato meets one, it stops that plan's rehearsal, reports every claim as **inconclusive** and exits with 2. That is a limit of Probato and says nothing about whether the migration is safe.

#### Queries

Application queries go in a SQL file. Each query is introduced by `-- name:` and, if it takes parameters, `-- params:` with one generator per `$n`: `int:<min>:<max>`, `email`, `text`, or `pick:<a>,<b>,...`.

```sql
-- name: sign_up
-- params: email
INSERT INTO accounts (email) VALUES ($1);
```

### Examples

| Plan | What it shows |
|:--|:--|
| [`examples/lock-wait/plan.yaml`](examples/lock-wait/plan.yaml) | A nullable `ADD COLUMN` queues behind a long transaction, and the old app's queries time out behind it. The safety claim "a nullable column is safe" is **refuted**. The lock-queue hazard is **reproduced**. |
| [`examples/lock-wait/plan-fixed.yaml`](examples/lock-wait/plan-fixed.yaml) | The same migration with `lock_timeout` 100ms and retries. It applies once the long transaction ends. The safety claim **held**, and the lock-queue hazard is **not reproduced**. |
| [`bench/m0.5/real-repo/cases/mattermost-000227/plan.yaml`](bench/m0.5/real-repo/cases/mattermost-000227/plan.yaml) | A real migration (Mattermost 000227) with a mixed-version window and a rollback. Run `sh bench/m0.5/real-repo/fetch.sh` first, because the migration files are AGPL and are not stored in this repository. |

### Tests

```bash
npm test
```

This runs offline tests of the verdict logic, of plan validation and of which server is used. They need no database.

## Bench

[`bench/`](bench/) holds eight cases: five migration procedures that break under these conditions and three fixed variants that pass. A script scores Squawk and pgfence on the same files. In three of the broken cases the migration files pass both linters' default rules and still break (pgfence's default policy does flag missing timeouts in the backfill SQL). `npm run bench` rehearses every case with the same engine as the CLI. Each case's claims are derived from its expected outcome, and the run checks that each claim gets the verdict the case expects. Results: [bench/RESULTS.md](bench/RESULTS.md). The M0.5 checks (generic AI review, public incidents, one real migration) are in [bench/m0.5/README.md](bench/m0.5/README.md).

```bash
npm ci && npm run bench
```

## License

Apache-2.0. Copyright 2026 MYNTAI Inc. See [LICENSE](LICENSE).
