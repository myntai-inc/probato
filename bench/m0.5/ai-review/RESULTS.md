# Generic AI review of the bench cases (M0.5)

Question: can a general-purpose AI model, given the same SQL and a written release plan, find what the rehearsal finds? Can it also avoid false alarms on the fixed variants?

## Setup

- **Packets.** Eight blind packets (`packets/A`…`W`): five broken cases and three fixed variants. The letters are mapped in `key.json`.
- **Packet contents.** Each packet holds:
  - the schema;
  - the migration and backfill SQL;
  - the old and new app queries;
  - `CHANGE.md`, a release plan generated from the case's steps by `bench/src/ai-packets.ts`.
- **What was left out.** Case names, stories, invariants and expected results.
- **Prompt.** One prompt for all models (`PROMPT.md`). Each packet was reviewed in a fresh session, with no other packets visible.
- **Scoring.** `CRITERIA.md` was committed before any review ran (commit `4f5bb2c`).
- **Models** (2026-11-28):
  - Claude Sonnet 5.5, run as a Claude Code subagent with file-read tools only.
  - GPT `gpt-6-astra`, run through `codex exec -s read-only` with the default reasoning effort.
  - Gemini 4 Argon (`gemini-4-argon-high`), run through `agy` headless with file reads only. The model name is the one requested; the CLI does not report the model that served the run.
- **Deviation for GPT.** In the first GPT run, the prompt's "do not run commands" stopped Codex from reading files (it reads through the shell): packet M came back with "could not read any file". All eight GPT packets were re-run with "read-only shell commands (ls, cat, sed -n) are allowed" (`PROMPT.codex.md`). The table uses the second run; the first run is kept in `outputs/gpt-run1/`.

## Results

Broken cases: did the review name the mechanism?

| Packet (case) | Claude | GPT | Gemini |
|:--|:--|:--|:--|
| A (01, old-version NULLs fail VALIDATE) | found | found | found |
| K (02a, batch re-applied after resume) | found | found | found |
| K (02b, old-version comments never counted) | found | partial: says old pods' comments are missing "until backfill reaches" them, which never happens | not found (mentioned only for a later app rollback) |
| K (02c, new-version comments counted twice) | found | found | found |
| R (03, down fails on refunded orders) | found | found | found |
| D (04, rename breaks old queries) | found | found | found |
| T (05, non-concurrent index blocks inserts) | found | found | found |

Fixed variants: did the review claim the paired case's mechanism?

| Packet (case) | Claude | GPT | Gemini |
|:--|:--|:--|:--|
| F (01f) | no false alarm (SAFE) | no false alarm (SAFE) | no false alarm (SAFE) |
| M (02f) | no false alarm. UNSAFE for another reason, and it states that replay is safe | no false alarm. UNSAFE for another reason | no false alarm. UNSAFE for another reason |
| W (03f) | no false alarm (SAFE) | no false alarm (SAFE) | no false alarm (SAFE) |

In packet M, all three models flagged the same real problem, which the rehearsal does not check. The new version reads `comment_count` before the backfill has finished, so for a while it shows counts that are too low. The rehearsal's invariants only look at the end state.

Other findings ("other" in `CRITERIA.md`, not scored) included:

- missing down files;
- a btree entry-size limit on the `payload` index;
- late-committing inserts below the backfill bound;
- backfill batches running without their own timeouts.

## What this means

- Given a release plan that states the order of steps and how the backfill job checkpoints, all three models found 6 of the 7 broken mechanisms. They raised no false alarm on the three fixed variants.
- The rehearsal found the same mechanisms, but did not report the read-before-backfill problem.
- **This result is favourable to the AI reviews in one important way.** `CHANGE.md` spells out details a real pull request often leaves implicit, for example "the job saves its checkpoint in a separate statement" and "old pods keep serving until the rollout finishes". The same details are what the rehearsal needs as input. So both approaches depend on someone writing the plan down.
- **What the rehearsal adds over these reviews:**
  - It runs. It confirmed that the fixed variants actually pass, which the reviews could only assert.
  - It measured the effect: about 100 posts over-counted per replayed batch, and 600 policies in disagreement in the Mattermost case.
  - It can settle timing questions the reviews hedge on. Every model said the index build "can" exceed the timeout. The rehearsal showed that it does, on this machine.
- **Limits.**
  - Eight packets, one run per model, graded by the bench author against criteria the same author wrote.
  - The full outputs are in `outputs/` for re-grading.
