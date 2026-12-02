# M0.5: cheaper checks before building a CLI

M0 showed that the bench cases break under rehearsal while per-statement linters stay quiet. A plan review pointed out that this was close to circular: the cases were written so that linters could not see them. M0.5 runs four cheaper checks before any CLI work.

| Check | Where | What it found |
|:--|:--|:--|
| 1. Fixed variants | `bench/cases/01f`, `02f`, `03f` and the "Broken vs fixed" table in [../RESULTS.md](../RESULTS.md) | The rehearsal passes all three fixed variants and breaks all three originals. Squawk and pgfence give the same findings for both versions of scenarios 1 and 3. For 01 this follows by construction, because 01f only reorders steps and its SQL is identical. For scenario 2 they report more on the fixed version, because they flag the trigger the fix adds. |
| 2. Generic AI review | [ai-review/RESULTS.md](ai-review/RESULTS.md) | Three models (Claude Sonnet 5.5, GPT gpt-6-astra, Gemini 4 Argon) got the same SQL and a written release plan. Of the 7 broken mechanisms, Claude found 7, GPT 6 plus 1 partly, and Gemini 6. None of the three raised a false alarm on the fixed variants. With the SQL alone, they still flagged most risks, but only as conditions ("if old instances still run"), and they could not tell 01 from 01f, whose SQL is identical. |
| 3. Public incidents | [INCIDENTS.md](INCIDENTS.md) | 23 public incidents. Default per-statement rules plausibly flag about 4. Backfill problems (6) and overlap problems (2) appear, but mostly as load or replication lag and as stale ORM caches. No incident had a resume or idempotency bug as its root cause, and none had a rollback as its root cause. |
| 4. One real migration | [real-repo/README.md](real-repo/README.md) | Mattermost 000227 behaves as its PR describes. Under an assumed mixed-version window, 600 of 2,000 policies ended up with the old and new releases disagreeing. The hand-written inputs took 64 lines. The hard part was learning each release's semantics from the PR text. |

## Observations

- **Linters do not distinguish broken from fixed procedures** in these cases. AI reviews given a written release plan did: they named the broken mechanisms and raised no false alarm on the fixed variants. Given the SQL alone, they turned the same findings into conditional warnings. The written plan made the difference, and it is also the rehearsal's input.
- **Some things only the rehearsal did:**
  - It ran the fixed variants and showed that they pass; the reviews could only assert that.
  - It showed that each failure happens, with counts such as 100 over-counted posts or 600 disagreeing policies. The counts depend on the synthetic traffic and the batch sizes chosen here.
  - It settled whether the index build outlasts the timeout on this machine, which the reviews left as "can".
- **The incident sample points elsewhere.** Its well-evidenced classes beyond lint are backfill load and replication lag, environmental lock waits, and stale ORM caches during overlap. The bench barely covers these, and scenario 2's resume bug has no public incident behind it.
- **Writing down the release semantics was needed in every approach:** which version reads which field, and how the job checkpoints. For the real migration, that information came from the PR description, not from the SQL.

All of this comes from small samples: 8 packets, 23 incidents, and one real migration.
