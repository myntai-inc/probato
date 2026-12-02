# One real migration, rehearsed by hand (M0.5)

This is a check of what it takes to rehearse someone else's real migration with the bench harness, and of what the rehearsal shows.

## The migration

Mattermost `server/channels/db/migrations/postgres/000227_move_auto_add_to_membership_rule.{up,down}.sql`, commit `d4d4e42a7a0755a207e36d3c6916df9e962e0ed5` ([mattermost/mattermost#37756](https://github.com/mattermost/mattermost/pull/37756)).

- The up moves the "auto-add members" setting off `AccessControlPolicies.Active` and onto `metadata.auto_add` of the policy's membership rule. It leaves `Active` untouched on purpose, so that a binary rollback keeps the old behaviour.
- The down strips the metadata and the carrier rules.
- The PR documents one loss: auto-add changes an administrator makes after the upgrade are lost on rollback.

Mattermost's server code is AGPL-3.0, so neither the two migration files nor the table definition from migration 000134 are copied into this Apache-2.0 repository. `fetch.sh` downloads them at the pinned commit.

## How to run it

```bash
sh bench/m0.5/real-repo/fetch.sh
```

```bash
docker compose up -d --wait db
```

```bash
node src/cli.ts rehearse bench/m0.5/real-repo/cases/mattermost-000227/plan.yaml
```

The plan states two claims: a hazard (with a mixed-version window, the two releases disagree on the setting), which the rehearsal reproduces, and a safety claim from the PR (the down removes every `auto_add` and carrier rule), which holds. M0.5 ran this case with the bench harness from a `case.json`; M1 rewrote the same steps and invariants as `plan.yaml`.

## What had to be written by hand

| Input | Lines | Knowledge needed |
|:--|:--|:--|
| `schema.sql` | 0 (fetched) | The table definition from migration 000134, fetched by `fetch.sh` |
| `seed.sql` | 14 | The rule shapes the up distinguishes (v0.3 rule, legacy wildcard, import-only, named rule only, inactive), read from the up's SQL |
| `queries.old.sql` / `queries.new.sql` | 10 / 10 | How each release reads and writes the setting. Taken from the PR description, not from Mattermost's Go code, so the queries are approximations |
| `case.json` (plan and 3 invariants; now `plan.yaml` with 2 claims) | about 30 | A release plan we chose: a mixed-version window, then a rollback that runs the down. The PR does not say whether mixed versions are supported for this release |

The author of this bench (an AI agent) needed a few minutes of wall time. That figure does not measure how long a human on the team would need. What took the effort was reading the PR to learn the two releases' semantics. The SQL files alone did not say which field each release reads.

## Result

Without traffic, the migration does what it says. After the up, 0 Active policies lacked `auto_add` and 0 inactive policies had it. After the down, 0 policies held `auto_add` or a carrier rule.

With a mixed-version window, where old admins toggle `Active` and new admins switch `auto_add` off:

- Right after the up, 2 Active policies already had no `auto_add`. The old release toggled them on while the up was running or just after.
- At the end of the overlap, 600 of 2,000 policies disagreed between `Active` (what the old release reads) and `auto_add` (what the new release reads).
- After the rollback, the down removed every `auto_add` and every carrier rule, as designed.

## What this does and does not show

- The rehearsal found nothing new about the migration's correctness; it matches the PR's description.
- What it adds is a number for an assumption the PR leaves implicit. If old and new servers run side by side, each release ignores the other's changes to the same setting.
  - Whether that window exists depends on how Mattermost clusters are upgraded. The PR says the server change and the enterprise change must ship together, and we did not check Mattermost's upgrade documentation.
  - This is not a bug report about Mattermost.
- Setting it up needed the release semantics in a human-readable form (the PR body), not only SQL. A tool that asks teams for old and new queries will depend on how well a team can state those semantics.
