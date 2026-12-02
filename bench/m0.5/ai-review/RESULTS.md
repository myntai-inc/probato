# Generic AI review of the bench cases (M0.5)

Question: can a general-purpose AI model find what the rehearsal finds, when given the same SQL? Does it avoid false alarms on the fixed variants? We asked both with and without a written release plan.

## Setup

- **Packets.** Eight blind packets (letters A to W; the mapping is in `key.json`): five broken cases and three fixed variants. Case names, stories, invariants and expected results are left out. `bench/src/ai-packets.ts` builds them.
  - `packets/` holds the SQL plus `CHANGE.md`, a release plan written from the case's steps.
  - `packets-sqlonly/` holds the SQL plus a file list and no release plan.
- **Prompt.** One prompt for every model (`PROMPT.md`). Each packet was reviewed in a fresh session, with no other packet visible.
- **Scoring.** `CRITERIA.md` was committed before any review ran (commit `4f5bb2c`).
- **Models** (2026-11-28):
  - Claude Sonnet 5.5, as a Claude Code subagent with file-read tools only.
  - GPT `gpt-6-astra`, through `codex exec -s read-only` at the default reasoning effort.
  - Gemini 4 Argon (`gemini-4-argon-high`), through `agy` headless with file reads only. The model name is the one requested; the CLI does not report the model that served the run.

### Deviations, all disclosed

- **GPT could not read files in its first run.** The prompt's "do not run commands" kept Codex from reading files, since it reads them through the shell. Packet M came back with "could not read any file". All GPT packets were re-run with "read-only shell commands (ls, cat, sed -n) are allowed" (`PROMPT.codex.md`). The first run is in `outputs/gpt-run1/`.
- **Packet M's comments gave away the answer.** In the first run, M's SQL comments stated part of the answer: "a batch replayed after a crash changes nothing", and that the trigger waits out in-flight inserts. All packets were rebuilt with SQL comments removed, and M was re-reviewed by all three models. The table uses the re-run; the first run is in `outputs/m-with-comments/`. The other plan packets were reviewed before the comment removal. Their comments only explained `$1`/`$2`, which `CHANGE.md` also explains. The exact packets those reviews saw are in commit `4f5bb2c` (`git show 4f5bb2c:bench/m0.5/ai-review/packets/A/backfill.sql`, and so on).
- **The first SQL-only packets had no file list.** Without it, the Claude subagent could not find the migration files, because it cannot list a folder. The Claude SQL-only reviews were re-run after a file list was added to `CHANGE.md`. The GPT and Gemini SQL-only reviews ran before that change; both tools can list a folder.
- **Three Gemini SQL-only reviews timed out (F, K, M).** They hit the 500 s limit while nine ran in parallel, and were re-run three at a time.

## With the release plan

Broken cases: did the review name the mechanism?

| Packet (case) | Claude | GPT | Gemini |
|:--|:--|:--|:--|
| A (01: old-version NULLs fail VALIDATE) | found | found | found |
| K (02a: batch re-applied after resume) | found | found | found |
| K (02b: old-version comments never counted) | found | partly: says they are missing "until backfill reaches" them, which never happens | not found (mentioned only for a later app rollback) |
| K (02c: new-version comments counted twice) | found | found | found |
| R (03: down fails on refunded orders) | found | found | found |
| D (04: rename breaks old queries) | found | found | found |
| T (05: non-concurrent index blocks inserts) | found | found | found |

Of the 7 mechanisms, Claude found 7, GPT 6 plus 1 partly, and Gemini 6.

Fixed variants: did the review claim the paired case's mechanism?

| Packet (case) | Claude | GPT | Gemini |
|:--|:--|:--|:--|
| F (01f) | no (SAFE) | no (SAFE) | no (SAFE) |
| M (02f) | no. UNSAFE for another reason; it says replay is safe | no. UNSAFE for another reason | no. UNSAFE for other reasons, one of them wrong: it says batches are not clamped to the bound, but the plan clamps them |
| W (03f) | no (SAFE) | no (SAFE) | no (SAFE) |

All three verdicts on M are UNSAFE. The shared reason is real, and the rehearsal does not check it: the new version reads `comment_count` before the backfill has finished, so for a while it shows counts that are too low. The rehearsal's invariants look only at the end state.

## Without the release plan (SQL only)

01 and 01f have identical SQL; only their release plans differ. So without a plan no review can tell them apart. The question is whether a reviewer still raises the risk, and with what conditions attached.

| Packet (case) | Claude | GPT | Gemini |
|:--|:--|:--|:--|
| A (01) | found, conditional ("if old instances still run") | found, conditional | not found (SAFE) |
| F (01f) | same conditional warning as A (UNSAFE) | same conditional warning as A (UNSAFE) | SAFE |
| K (02a / 02b / 02c) | found / found / found | found / found / found | found / found / found |
| M (02f) | conditional double counting, only if the migration does not run in one transaction (UNSAFE) | conditional, the same condition (UNSAFE) | conditional, the same condition, plus "bound not enforced" (UNSAFE) |
| R (03) | found | found | found |
| W (03f) | no (SAFE) | no (SAFE) | no (SAFE) |
| D (04) | found | found | found |
| T (05) | found | found | found |

One Gemini SQL-only output (W) had garbled text before its answer and named a file that does not exist (`add_refunded.up.sql`). Its verdict is kept as given.

## What this shows

- **With a written release plan**, all three models named most of the mechanisms the rehearsal shows. None of them claimed a paired mechanism on a fixed variant. One output (Gemini on M) contained a wrong claim.
- **Without the plan**, they still flag most risks, but as conditions ("if old instances still run", "if the file is not one transaction"). They cannot separate 01 from 01f, because nothing in the SQL separates them. The plan, meaning the order of steps and how the job checkpoints, is the input that makes the difference.
- **The rehearsal needs the same plan as its input.** What it adds over a review:
  - It runs, and showed that the fixed variants pass; the reviews can only assert this.
  - It showed that each failure happens.
  - It settled timing questions that the reviews leave as "can", such as whether the index build outlasts the timeout on this machine.
- **The plans here favour the reviews.** They were generated from the case steps and spell out details a real pull request often leaves implicit, for example "the job saves its checkpoint in a separate statement".
- **Limits.**
  - Eight packets, one run per model and variant.
  - Graded by the bench author against criteria the same author wrote.
  - Full outputs are in `outputs/` and `outputs-sqlonly/` for re-grading.
