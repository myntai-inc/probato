# Bench (M0)

Five PostgreSQL migration cases, each reproducible with Docker, and a scoring
script that runs [Squawk](https://github.com/sbdchd/squawk) and
[pgfence](https://pgfence.pages.dev/) (static `analyze` and Docker-based
`trace`) on the same migration and backfill files. Results: [RESULTS.md](RESULTS.md).

In three cases the **migration files are lint-clean under the default rules** of
both tools (pgfence's default policy still flags missing timeouts in the backfill
SQL, which is not a migration file): every migration
statement is the form linters recommend (a nullable column or one with a constant
default, `CHECK ... NOT VALID` then `VALIDATE`, plain DML), and the failure comes only from the sequence around
the migration. Two are **control** cases that per-statement linters are designed
to catch. Squawk is also scored with all of its opt-in rules; one opt-in rule
(`ban-new-write-restriction`) warns about scenario 1's contract step, though it
fires on any new constraint regardless of order (see RESULTS.md).

| Case | Kind | What happens |
|:--|:--|:--|
| `01-expand-old-writer` | scenario 1 | Expand adds a nullable column and backfills it while old pods still insert rows without it. The later contract (`CHECK ... NOT VALID`, `VALIDATE`) fails on those rows. |
| `02-backfill-resume` | scenario 2 | A batched counter backfill (relative `UPDATE`) is killed after a batch commits but before its checkpoint is saved; the resumed job re-applies the batch. Old pods add comments the counter never sees. |
| `03-rollback-new-values` | scenario 3 | The up adds a status value; the new version uses it; the mirror-image down cannot remove it because rows still reference it, so the rollback fails. |
| `04-direct-rename` | control | Direct `RENAME COLUMN` while old pods still query the old name. |
| `05-blocking-index` | control | `CREATE INDEX` without `CONCURRENTLY` on 2M rows blocks inserts past the app's `statement_timeout`. |
| `01f`, `02f`, `03f` | fixed variants | Same data and traffic as 01-03 with a safe procedure; the rehearsal must pass them (`expectClean`). |

M0.5 follow-up checks (fixed variants, a generic AI review, public incidents, one real migration): [m0.5/README.md](m0.5/README.md).

## Re-run it

Requirements: Docker, and Node 24+ for the scoring step.

Only the rehearsal (no Node needed):

```bash
HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose run --rm --build bench
```

The IDs keep `bench/out` writable by you on rootful Linux; without them the
container writes as root. With rootless Docker your user is UID 0 inside the
container, so use `HOST_UID=0 HOST_GID=0` there. Docker Desktop needs neither.

Rehearsal plus scoring (writes `bench/RESULTS.md`, raw output in `bench/out/`):

```bash
npm ci
```

```bash
npm run bench
```

`npm run bench` starts the Postgres service from `docker-compose.yml`
(`postgres:17.7`, port 55432), rehearses each case in its own database, then
runs `squawk-cli@2.74.0` and `@flvmnt/pgfence@0.8.1` (pinned in
`package-lock.json`). pgfence trace builds one throwaway image per migration
step (`probato-trace:<case>-<n>`) whose `template1` holds the schema plus the
earlier steps. Remove them afterwards with
`docker image rm $(docker images -q probato-trace)`.

To rehearse on another disposable server, set `PROBATO_DATABASE_URL` for
`npm run bench`. The Docker command above always uses the compose service.
`DATABASE_URL` is ignored by both. The run drops and recreates one `probato_*` database per case (two for
a case with a control run).

pgfence sends anonymous usage telemetry by default. The scoring script sets
`DO_NOT_TRACK=1` and `PGFENCE_TELEMETRY=0` for every pgfence call.

## Case layout

```
cases/<id>/
  case.json         story, steps, invariants, expected outcome, relevantRules
  schema.sql        schema before the migration
  seed.sql          synthetic data
  migrations/*.sql  applied in the order the steps list them, one transaction per file
  queries.old.sql   queries of the old app version (-- name / -- params annotations)
  queries.new.sql   queries of the new app version
  backfill.sql      one backfill batch ($1 = last id, $2 = batch upper bound), if any
```

Steps are `traffic` start/stop for each app version, `migrate`, `backfill`
(optionally `crashAfterBatch`), `check` and `sleep`; the same steps a Probato
plan uses (see the plan format in the [top-level README](../README.md)).

The rehearsal (`npm run rehearse`, part of `npm run bench`) runs each case with
the engine in `src/`, the same code as `node src/cli.ts rehearse`. A case.json is
read as a plan whose claims come from its expected outcome (`src/legacy.ts`):

- `expectBroken` becomes a hazard claim. The case counts as broken only if every
  entry is observed: a named migration fails, a named invariant is violated, or
  an app version gets query errors after a given step. No other step may fail;
  if one does, the claim is inconclusive and the case does not count as broken.
- `expectClean` becomes a safety claim (`allClean`). A fixed variant also carries
  its paired case's hazard claim when that claim's references exist in the
  variant (01f and 02f; 03f has no down migration). That hazard should come back
  "not reproduced".

The run exits non-zero unless every claim gets the verdict the bench expects.
Reports per case go to `bench/out/reports/<case>.md` and `.json`.

## Scoring rules

For each tool, a case is `caught` if the tool reports one of the rules listed
in that case's `relevantRules` at warning level (Squawk) or MEDIUM risk and
above (pgfence). `noted-low` means the rule appeared but was rated LOW/SAFE.
`flagged-other` means the tool warned about something else. `silent` means
nothing above LOW. The `relevantRules` lists were committed before the first
scoring run (the author had seen tool output while writing the cases); one was
widened afterwards in the tool's favor, as noted in that `case.json`. The raw
findings are in RESULTS.md so anyone can re-map them.

`squawk-rules-2.74.0.txt` lists every rule name Squawk 2.74.0 accepts for
`--include` (names taken from the binary and checked one by one against the
CLI, which rejects unknown names).

## Limits

- Self-authored cases, five of them. No incident data from private sources.
- Synthetic data and three workers per app version. This shows that the
  failure exists, not how often it happens in production.
- Case 05 breaks only if the 2M-row index build takes longer than the app's
  500ms `statement_timeout` (about 1.4s on the machine that produced
  RESULTS.md). On a much faster host it may not break; the step time is in the
  rehearsal log.
- Generic AI review is not compared in M0.
