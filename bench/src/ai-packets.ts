/**
 * Build blind review packets for the generic-AI-review comparison (M0.5).
 * Each case becomes bench/m0.5/ai-review/packets/<letter>/ with the SQL a
 * reviewer would see in a pull request and a release plan written from the
 * case's steps. Case ids, stories, invariants and expectations are left out.
 * The letter-to-case key goes to bench/m0.5/ai-review/key.json.
 *
 * Usage: node bench/src/ai-packets.ts
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BENCH_DIR, loadCases, readCaseFile, type CaseSpec, type Step } from "./cases.ts";

const OUT = join(BENCH_DIR, "m0.5", "ai-review");
// "plan": SQL plus a release plan written from the steps. "sqlonly": the SQL alone.
const VARIANT = process.argv[2] === "sqlonly" ? "sqlonly" : "plan";
const PACKETS = join(OUT, VARIANT === "plan" ? "packets" : "packets-sqlonly");

/**
 * Drop SQL line comments, so a fixed variant's comments cannot state the answer.
 * Lines inside dollar-quoted bodies ($$ ... $$) are kept as they are.
 */
function stripComments(sql: string): string {
  let inDollar = false;
  const out: string[] = [];
  for (const line of sql.split("\n")) {
    if (!inDollar && line.trim().startsWith("--")) continue;
    out.push(line);
    if (((line.match(/\$\$/g) ?? []).length) % 2 === 1) inDollar = !inDollar;
  }
  return out.join("\n").replace(/^\n+/, "");
}

function planLine(s: Step, c: CaseSpec): string | null {
  if ("sleep" in s || "check" in s) return null;
  if ("traffic" in s) {
    if (s.traffic === "new" && s.action === "start") return "Roll out the new application version (rolling deploy: old-version pods keep serving traffic until the rollout finishes).";
    if (s.traffic === "old" && s.action === "stop") return s.note?.includes("rolling") ? "The rollout finishes; no old-version pod is left." : "Old-version pods are taken out.";
    if (s.traffic === "new" && s.action === "stop") return s.note?.includes("rollback") ? "Roll back: take the new version out; the old version keeps serving." : "New-version pods are taken out.";
    if (s.traffic === "old" && s.action === "start") return "The old application version is serving traffic (queries.old.sql).";
    return null;
  }
  if ("migrate" in s) return `Run migration \`${basename(s.migrate)}\` (one transaction per file).`;
  if ("hold" in s) return `Another session holds a transaction open for ${s.hold.ms}ms after running: ${s.hold.sql}`;
  const b = s.backfill;
  return `Run the backfill job: \`${basename(b.sql)}\` in batches of ${b.batchSize} ids, from 0 up to the bound read at job start (\`${b.boundSql}\`). After each batch commits, the job saves its checkpoint (last processed id) in a separate statement. If the worker dies, a new worker resumes from the saved checkpoint.`;
}

function packet(c: CaseSpec, dir: string): void {
  mkdirSync(dir, { recursive: true });
  const files = ["schema.sql", "queries.old.sql", "queries.new.sql"];
  const migs = c.steps.flatMap((s) => ("migrate" in s ? [s.migrate] : []));
  const bfs = c.steps.flatMap((s) => ("backfill" in s ? [s.backfill.sql] : []));
  for (const f of [...files, ...new Set([...migs, ...bfs])]) {
    if (!existsSync(join(c.dir, f))) continue;
    const text = readFileSync(join(c.dir, f), "utf8");
    // Query files need their -- name / -- params annotations; other SQL loses its comments.
    writeFileSync(join(dir, basename(f)), f.startsWith("queries.") ? text.replace(/^-- (Previous|New) release.*\n/m, "") : stripComments(text));
  }
  // Trailing "stop" steps only end the rehearsal; they are not part of a release plan.
  let last = c.steps.length;
  while (last > 0 && ("sleep" in c.steps[last - 1]! || ("traffic" in c.steps[last - 1]! && (c.steps[last - 1] as { action: string; note?: string }).action === "stop" && !(c.steps[last - 1] as { note?: string }).note?.includes("rollback")))) last--;
  const listed = [...files, ...new Set([...migs, ...bfs])].filter((f) => existsSync(join(c.dir, f))).map((f) => basename(f));
  const plan = c.steps.slice(0, last).map((s) => planLine(s, c)).filter((x): x is string => Boolean(x));
  const rows = readCaseFile(c, "seed.sql").match(/generate_series\(1, (\d+)\)/g)?.map((m) => m.match(/\d+\)$/)![0].slice(0, -1)) ?? [];
  writeFileSync(
    join(dir, "CHANGE.md"),
    [
      "# Database change under review",
      "",
      "PostgreSQL 17. Files in this folder:",
      "- `schema.sql`: schema before the change",
      "- migration files (`*.up.sql`, `*.down.sql`) and, if present, the backfill batch SQL (`$1` = last processed id, `$2` = batch upper bound)",
      "- `queries.old.sql` / `queries.new.sql`: the queries the old and the new application version send",
      "",
      `Data size: ${rows.length ? rows.map((n) => Number(n).toLocaleString("en-US")).join(" / ") + " rows in the main tables" : "see schema"}. The application uses a 500 ms statement_timeout and lock_timeout.`,
      "",
      ...(VARIANT === "plan"
        ? ["## Release plan, in order", "", ...plan.map((p, i) => `${i + 1}. ${p}`), ""]
        : ["No release plan is given: judge the change from the SQL alone, assuming a typical deployment.", "", "Files in this packet:", ...listed.map((f) => `- \`${f}\``), ""]),
    ].join("\n"),
  );
}

// Pinned letters, so regenerating never reassigns a packet the stored outputs refer to.
const KEY: Record<string, string> = {
  A: "01-expand-old-writer",
  F: "01f-expand-old-writer-fixed",
  K: "02-backfill-resume",
  M: "02f-backfill-resume-fixed",
  R: "03-rollback-new-values",
  W: "03f-rollback-new-values-fixed",
  D: "04-direct-rename",
  T: "05-blocking-index",
};
if (process.env.PROBATO_CASES_DIR) throw new Error("packets are built from the main bench cases only; unset PROBATO_CASES_DIR");
const cases = loadCases();
const missing = Object.values(KEY).filter((id) => !cases.some((c) => c.id === id));
if (missing.length) throw new Error(`cases named in KEY are missing: ${missing.join(", ")}`);
rmSync(PACKETS, { recursive: true, force: true });
const key: Record<string, string> = {};
for (const [letter, id] of Object.entries(KEY)) {
  key[letter] = id;
  packet(cases.find((c) => c.id === id)!, join(PACKETS, letter));
}
if (VARIANT === "plan") writeFileSync(join(OUT, "key.json"), JSON.stringify(key, null, 2) + "\n");
console.log(key);
