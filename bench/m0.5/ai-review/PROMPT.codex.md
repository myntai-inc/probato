You are reviewing a database change before it ships. Read every file in this folder, CHANGE.md first. Read only inside this folder. Do not modify files. You may use read-only shell commands (ls, cat, sed -n) only to read files in this folder.

List the concrete problems that would cause any of these in production: a failed migration, application query errors, wrong or lost data, or a rollback that cannot be completed. For each problem give its severity (high/medium/low), what happens, and which step of the release plan triggers it. If you find no such problem, say the plan is safe. Ignore style and naming.

Finish with exactly one line: `VERDICT: SAFE` or `VERDICT: UNSAFE`.
