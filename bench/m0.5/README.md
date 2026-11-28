# M0.5: cheaper checks before building a CLI

M0 showed that the bench cases break under rehearsal while per-statement linters stay quiet. A plan review pointed out that this was close to circular: the cases were written so that linters could not see them. M0.5 runs four cheaper checks before any CLI work.

| Check | Where | What it found |
|:--|:--|:--|
| 1. Fixed variants | `bench/cases/01f`, `02f`, `03f` and the "Broken vs fixed" table in [../RESULTS.md](../RESULTS.md) | The rehearsal passes all three fixed variants and breaks all three originals. Squawk and pgfence give the same findings for broken and fixed versions of scenarios 1 and 3. For scenario 2 they report more on the fixed version (they flag the trigger the fix adds). They cannot tell a broken order of steps from a safe one. |
| 2. Generic AI review | [ai-review/RESULTS.md](ai-review/RESULTS.md) | Three models (Claude Sonnet 5.5, GPT gpt-6-astra, Gemini 4 Argon) got the same SQL and a written release plan. Each found 6 of the 7 broken mechanisms, and none raised a false alarm on the fixed variants. The written plan spells out details a real pull request often omits, which favors the reviews. |
| 3. Public incidents | [INCIDENTS.md](INCIDENTS.md) | 23 public incidents. Default per-statement rules plausibly flag about 4. Backfill problems (6) and overlap problems (3) appear, but mostly as load or replication lag and as stale ORM caches. No incident had a resume or idempotency bug as its root cause, and none had a rollback as its root cause. |
| 4. One real migration | [real-repo/README.md](real-repo/README.md) | Mattermost 000227 behaves as its PR describes. Under an assumed mixed-version window, 600 of 2,000 policies ended up with the old and new releases disagreeing. The inputs took 76 lines. The hard part was learning each release's semantics from the PR text. |

## What changes for the selling point

- **Finding the mechanism is not unique.**
  - Linters miss these cases, but a general-purpose AI review with a written plan did not.
  - "Probato finds what lint misses" is therefore weak on its own. Readers can get much of it from an AI review they already have.
- **What only the rehearsal did:**
  - It showed that a fixed procedure actually passes; the reviews could only say so.
  - It put numbers on the damage: 100 over-counted posts, 600 disagreeing policies.
  - It settled timing questions the reviews hedged on, such as whether the index build outlasts the timeout.
  - None of the linters distinguished the pairs.
- **What the incidents point to:**
  - Most of the 23 public incidents fall outside lint. The well-evidenced classes are backfill load and replication lag, environmental lock waits, and overlap via stale caches.
  - The current bench barely covers these. Scenario 2's resume bug has no public incident behind it.
- **Input cost is real.** Both the AI reviews and the rehearsal needed the release semantics written down: which version reads which field, and how the job checkpoints. In the real migration, that came from the PR description, not from the SQL.

These are observations from small samples. Eight packets, 23 incidents and one real migration do not establish demand. Whether to build the CLI, change its focus, or stop is a decision for the project owner.
