/**
 * Score each bench case with Squawk, pgfence (static) and pgfence trace, and
 * combine that with the rehearsal outcome (bench/out/rehearsal.json) into
 * bench/RESULTS.md.
 *
 * Usage: node bench/src/score.ts   (needs Docker for pgfence trace)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { BENCH_DIR, OUT_DIR, loadCases, migrationFiles, readCaseFile, type CaseSpec } from "./cases.ts";
import type { CaseResult } from "./rehearse.ts";

const BIN = join(BENCH_DIR, "..", "node_modules", ".bin");
const PG_VERSION = "17";
const PG_IMAGE = "postgres:17.7"; // keep in sync with docker-compose.yml
// pgfence sends anonymous usage telemetry by default; the bench opts out.
const ENV = { ...process.env, DO_NOT_TRACK: "1", PGFENCE_TELEMETRY: "0" };

type Verdict = "caught" | "noted-low" | "flagged-other" | "silent" | "tool-error" | "false-alarm" | "false-alarm-low";
interface Finding {
  file: string;
  rule: string;
  level: string;
  message: string;
}
interface ToolScore {
  verdict: Verdict;
  findings: Finding[];
  errors: string[];
}

function run(cmd: string, args: string[]): string {
  try {
    return execFileSync(join(BIN, cmd), args, { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  } catch (e) {
    const err = e as { stdout?: string; message: string };
    if (err.stdout) return err.stdout; // both tools exit non-zero when they report findings
    throw e;
  }
}

// Squawk levels are lower-cased; pgfence risks and policy severities keep their case.
const FLAG_LEVELS = new Set(["warning", "error", "MEDIUM", "HIGH", "CRITICAL", "policy-warning", "policy-error"]);
const isFlagged = (f: Finding) => FLAG_LEVELS.has(f.level);

function verdict(findings: Finding[], relevant: string[], errors: string[]): Verdict {
  const flagged = findings.filter(isFlagged);
  if (flagged.some((f) => relevant.includes(f.rule))) return "caught";
  if (findings.some((f) => relevant.includes(f.rule))) return "noted-low";
  if (errors.length) return "tool-error";
  if (flagged.length) return "flagged-other";
  return "silent";
}

/** Files handed to the linters: every migration step, plus the backfill batch SQL if the case has one. */
function lintFiles(c: CaseSpec): string[] {
  const backfills = c.steps.flatMap((s) => ("backfill" in s ? [s.backfill.sql] : []));
  return [...migrationFiles(c), ...backfills].map((f) => join(c.dir, f));
}

// Every rule Squawk 2.74.0 accepts for --include, so opt-in rules are scored too.
const SQUAWK_ALL_RULES = readFileSync(join(BENCH_DIR, "squawk-rules-2.74.0.txt"), "utf8").split("\n").filter(Boolean);

function squawk(c: CaseSpec, allRules = false): ToolScore {
  const files = lintFiles(c);
  const include = allRules ? [`--include=${SQUAWK_ALL_RULES.join(",")}`] : [];
  // The rehearsal applies each file in its own transaction, so Squawk is told the same.
  const out = run("squawk", ["--reporter", "json", "--pg-version", `${PG_VERSION}.0`, "--assume-in-transaction", ...include, ...files]);
  const raw = JSON.parse(out || "[]") as any[];
  const isParseError = (v: any) => String(v.rule_name).includes("syntax-error") || !v.rule_name;
  const errors = raw.filter(isParseError).map((v) => `${String(v.file).split("/").pop()}: ${v.message}`);
  const findings: Finding[] = raw.filter((v) => !isParseError(v)).map((v) => ({
    file: String(v.file).split("/").pop()!,
    rule: v.rule_name,
    level: String(v.level).toLowerCase(),
    message: v.message,
  }));
  return { verdict: verdict(findings, c.relevantRules.squawk, errors), findings, errors };
}

function pgfenceFindings(json: any): { findings: Finding[]; errors: string[] } {
  const findings: Finding[] = [];
  const errors: string[] = [];
  for (const r of json.results) {
    const file = String(r.filePath).split("/").pop()!;
    for (const ch of r.checks ?? []) {
      if (ch.verification === "error" || ch.verification === "cascade-error" || String(ch.ruleId).startsWith("trace-error")) {
        errors.push(`${file} ${ch.ruleId}: ${ch.executionError ?? ch.message}`);
        continue;
      }
      const tag = ch.verification && ch.verification !== "static" ? ` [trace: ${ch.verification}]` : "";
      findings.push({ file, rule: ch.ruleId, level: ch.risk, message: ch.message + tag });
    }
    for (const p of r.policyViolations ?? []) {
      findings.push({ file, rule: p.ruleId, level: `policy-${p.severity}`, message: p.message });
    }
    // In trace output `errors` is a count; the messages arrive as error checks above.
  }
  return { findings, errors };
}

function pgfenceStatic(c: CaseSpec): ToolScore {
  const files = lintFiles(c);
  const out = run("pgfence", ["analyze", "--output", "json", "--min-pg-version", PG_VERSION, ...files]);
  const { findings, errors } = pgfenceFindings(JSON.parse(out));
  return { verdict: verdict(findings, c.relevantRules.pgfence, errors), findings, errors };
}

/**
 * pgfence trace starts its own Postgres container and creates a fresh database
 * from template1. For each migration step we build a throwaway image whose
 * template1 already holds the schema plus the earlier steps, then trace that
 * step's file alone (putting the schema in the same file would make pgfence
 * treat the tables as created by the migration and skip its static rules).
 */
function pgfenceTrace(c: CaseSpec): ToolScore {
  const files = migrationFiles(c);
  const findings: Finding[] = [];
  const errors: string[] = [];
  let setup = readCaseFile(c, "schema.sql") + "\n";
  for (const [i, f] of files.entries()) {
    const ctx = join(OUT_DIR, "trace", c.id, String(i));
    mkdirSync(ctx, { recursive: true });
    writeFileSync(join(ctx, "setup.sql"), setup);
    writeFileSync(join(ctx, "01_setup.sh"), '#!/bin/sh\nset -e\npsql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d template1 -f /setup.sql\n');
    writeFileSync(join(ctx, "Dockerfile"), `FROM ${PG_IMAGE}\nCOPY setup.sql /setup.sql\nCOPY 01_setup.sh /docker-entrypoint-initdb.d/\n`);
    const tag = `probato-trace:${c.id}-${i}`;
    execFileSync("docker", ["build", "-q", "-t", tag, ctx], { stdio: ["ignore", "ignore", "inherit"] });
    const out = run("pgfence", ["trace", "--output", "json", "--docker-image", tag, join(c.dir, f)]);
    const r = pgfenceFindings(JSON.parse(out));
    findings.push(...r.findings);
    errors.push(...r.errors);
    setup += `\n${readCaseFile(c, f)}`;
  }
  return { verdict: verdict(findings, c.relevantRules.pgfence, errors), findings, errors };
}

function rehearsalSummary(r: CaseResult | undefined): string {
  if (!r) return "not run";
  if (r.expectClean && !r.error) {
    return r.clean ? "**passes**: no failed step, no app query error, invariants hold" : `**does not pass**: ${r.steps.filter((s) => !s.ok).map((s) => s.error).join("; ") || r.invariants.filter((i) => !i.ok).map((i) => i.detail).join("; ") || "app query errors"}`;
  }
  const failed = r.steps.filter((s) => !s.ok).map((s) => `${"migrate" in s.step ? s.step.migrate.split("/").pop() : "step"} failed`);
  const inv = r.invariants.filter((i) => !i.ok).map((i) => i.detail);
  if (r.error) return `rehearsal crashed: ${r.error}`;
  // Count app errors only from the first migration step on; earlier errors are baseline noise.
  const firstMigrate = r.steps.findIndex((s) => "migrate" in s.step);
  const errs = (["old", "new"] as const).flatMap((v) => {
    const entries = Object.entries(r.traffic[v]);
    const after = entries.filter(([p]) => Number(p) >= firstMigrate).reduce((a, [, s]) => a + s.errors, 0);
    const before = entries.filter(([p]) => Number(p) < firstMigrate).reduce((a, [, s]) => a + s.errors, 0);
    return [
      ...(after ? [`${after} ${v}-app query errors`] : []),
      ...(before ? [`${before} ${v}-app errors before the migration (baseline)`] : []),
    ];
  });
  const ctl = r.control ? `<br>control, ${r.control.description}: ${r.control.invariants.map((i) => (i.ok ? `${i.name} holds` : i.detail)).join("; ")}` : "";
  return `${r.broken ? "**breaks**" : "does not break"}: ${[...failed, ...errs, ...inv].join("; ") || "no failure observed"}${ctl}`;
}

const cell = (s: ToolScore) => {
  const rules = [...new Set(s.findings.filter(isFlagged).map((f) => f.rule))];
  const low = [...new Set(s.findings.filter((f) => !isFlagged(f)).map((f) => f.rule))];
  const parts = [`**${s.verdict}**`];
  if (rules.length) parts.push(rules.map((r) => `\`${r}\``).join(", "));
  if (low.length) parts.push(`LOW: ${low.map((r) => `\`${r}\``).join(", ")}`);
  if (s.errors.length) parts.push(`${s.errors.length} tool errors`);
  return parts.join("<br>");
};

function version(tool: string): string {
  try {
    return run(tool, ["--version"]).trim();
  } catch {
    return `${tool} (version unknown: --version failed)`;
  }
}

if (process.env.PROBATO_CASES_DIR) {
  throw new Error("score.ts writes bench/RESULTS.md for the main bench only; unset PROBATO_CASES_DIR");
}
const rehearsalPath = join(OUT_DIR, "rehearsal.json");
if (!existsSync(rehearsalPath)) throw new Error("run `node bench/src/rehearse.ts` first");
const rehearsal: CaseResult[] = JSON.parse(readFileSync(rehearsalPath, "utf8"));
const missing = loadCases().filter((c) => !rehearsal.some((r) => r.id === c.id)).map((c) => c.id);
if (missing.length) {
  throw new Error(`rehearsal.json lacks ${missing.join(", ")}; run \`node bench/src/rehearse.ts\` for all cases first`);
}
const rehearsedAt = rehearsal.map((r) => r.finishedAt).filter(Boolean).sort().at(-1) ?? "unknown";
const versions = {
  squawk: version("squawk"),
  pgfence: version("pgfence"),
  postgres: rehearsal[0]?.postgres ?? "?",
  node: process.version,
};

/** A tool that crashes (no parseable output) scores tool-error for that case instead of aborting the run. */
function safely(name: string, c: CaseSpec, fn: () => ToolScore): ToolScore {
  try {
    return fn();
  } catch (e) {
    const msg = (e as Error).message.split("\n")[0]!;
    console.error(`  ${name} failed on ${c.id}: ${msg}`);
    return { verdict: "tool-error", findings: [], errors: [msg] };
  }
}

/**
 * A fixed variant has nothing to catch: a hit on the paired case's rule there is
 * the same warning on a procedure the rehearsal shows to be safe.
 */
function forFixed(c: CaseSpec, t: ToolScore): ToolScore {
  if (!c.expectClean) return t;
  const v = t.verdict === "caught" ? "false-alarm" : t.verdict === "noted-low" ? "false-alarm-low" : t.verdict;
  return { ...t, verdict: v as Verdict };
}

const rows = loadCases().map((c) => {
  console.error(`scoring ${c.id} ...`);
  return {
    c,
    r: rehearsal.find((x) => x.id === c.id),
    sq: forFixed(c, safely("squawk", c, () => squawk(c))),
    sqAll: forFixed(c, safely("squawk (all rules)", c, () => squawk(c, true))),
    st: forFixed(c, safely("pgfence analyze", c, () => pgfenceStatic(c))),
    tr: forFixed(c, safely("pgfence trace", c, () => pgfenceTrace(c))),
  };
});
writeFileSync(join(OUT_DIR, "score.json"), JSON.stringify(rows.map(({ c, r, sq, sqAll, st, tr }) => ({ id: c.id, broken: r?.broken, control: r?.control, squawk: sq, squawkAllRules: sqAll, pgfenceStatic: st, pgfenceTrace: tr })), null, 2));

const md: string[] = [];
md.push("# M0 bench results", "");
md.push(`Generated by \`npm run bench\`; rehearsal finished ${rehearsedAt}. Tools: ${versions.squawk}, pgfence ${versions.pgfence}; rehearsal on PostgreSQL ${versions.postgres}; Node ${versions.node}.`, "");
md.push("Verdicts: **caught** = the tool reported a rule that names this case's failure mechanism (rules listed per case in `relevantRules` of `case.json`); **noted-low** = that rule appeared but the tool rated it LOW/SAFE; **flagged-other** = the tool warned (Squawk warning, pgfence MEDIUM+ or policy) about something else; **silent** = nothing above LOW; **tool-error** = the tool could not analyze the case. On a fixed variant, a hit on the paired case's rule is shown as **false-alarm** (or **false-alarm-low** at LOW/SAFE): nothing is broken there.", "");
md.push("Squawk runs with `--pg-version 17.0 --assume-in-transaction` (the rehearsal applies each file in its own transaction), once with its default rules and once with every rule it accepts for `--include` ([list](squawk-rules-2.74.0.txt)). pgfence runs with `--min-pg-version 17` / `--docker-image` on PostgreSQL 17.7 and its default policy.", "");
md.push("| Case | Kind | Rehearsal (old/new overlap, interrupted backfill, rollback) | Squawk (default rules) | Squawk (all rules) | pgfence analyze | pgfence trace |");
md.push("|:--|:--|:--|:--|:--|:--|:--|");
for (const { c, r, sq, sqAll, st, tr } of rows) {
  const kind = c.expectClean ? `fixed variant of ${c.scenario ? `scenario ${c.scenario}` : c.variantOf}` : c.scenario ? `scenario ${c.scenario}` : "control";
  md.push(`| \`${c.id}\` | ${kind} | ${rehearsalSummary(r)} | ${cell(sq)} | ${cell(sqAll)} | ${cell(st)} | ${cell(tr)} |`);
}
md.push("");
const scen = rows.filter((x) => x.c.scenario && !x.c.expectClean);
const control = rows.filter((x) => !x.c.scenario && !x.c.expectClean);
const fixed = rows.filter((x) => x.c.expectClean);
type Key = "sq" | "sqAll" | "st" | "tr";
const dist = (xs: typeof rows, k: Key) => {
  const n: Record<string, number> = {};
  for (const x of xs) n[x[k].verdict] = (n[x[k].verdict] ?? 0) + 1;
  return Object.entries(n).map(([v, k2]) => `${k2} ${v}`).join(", ");
};
const tools: [Key, string][] = [["sq", "Squawk (default rules)"], ["sqAll", "Squawk (all rules)"], ["st", "pgfence analyze"], ["tr", "pgfence trace"]];
md.push("## Summary", "");
md.push(`- Scenarios 1-3 (${scen.length}): the rehearsal broke ${scen.filter((x) => x.r?.broken).length}/${scen.length}. ${tools.map(([k, n]) => `${n}: ${dist(scen, k)}`).join(". ")}.`);
if (fixed.length) {
  md.push(`- Fixed variants (${fixed.length}): the rehearsal passed ${fixed.filter((x) => x.r?.clean).length}/${fixed.length}. ${tools.map(([k, n]) => `${n}: ${dist(fixed, k)}`).join(". ")}.`);
}
md.push(`- Control cases (${control.length}): the rehearsal broke ${control.filter((x) => x.r?.broken).length}/${control.length}. ${tools.map(([k, n]) => `${n}: ${dist(control, k)}`).join(". ")}.`);
md.push("");
if (fixed.length) {
  md.push("## Broken vs fixed: can each tool tell them apart?", "");
md.push("Each fixed variant keeps the broken case's tables, seed data and traffic shape; the \"What changes\" column (from `variantChange` in case.json) says what differs. Where only the order of steps changes, the SQL files are identical and identical lint findings follow by construction. A tool tells a pair apart only if its findings differ. Rule IDs below are the flagged ones (Squawk warnings, pgfence MEDIUM+ and policy).", "");
  md.push("| Pair | What changes | Rehearsal | Squawk (default) | Squawk (all rules) | pgfence analyze | pgfence trace |");
  md.push("|:--|:--|:--|:--|:--|:--|:--|");
  const ids = (t: ToolScore) => [...new Set(t.findings.filter(isFlagged).map((f) => f.rule))].sort();
  for (const f of fixed) {
    const b = rows.find((x) => x.c.id === f.c.variantOf);
    if (!b) continue;
    const cmp = (k: Key) => {
      const x = ids(b[k]), y = ids(f[k]);
      const same = x.join(",") === y.join(",");
      return `${same ? "same" : "**differs**"}: ${x.length ? x.map((r) => `\`${r}\``).join(", ") : "none"} → ${y.length ? y.map((r) => `\`${r}\``).join(", ") : "none"}`;
    };
    const reh = `${b.r?.broken ? "breaks" : "?"} → ${f.r?.clean ? "passes" : "?"}`;
    md.push(`| \`${b.c.id}\` → \`${f.c.id}\` | ${f.c.variantChange ?? "not stated"} | ${reh} | ${cmp("sq")} | ${cmp("sqAll")} | ${cmp("st")} | ${cmp("tr")} |`);
  }
  md.push("");
}
md.push("## Reading these results", "");
md.push("- Squawk and pgfence check each statement for lock and compatibility hazards. Neither claims to model application versions, job interruptions or rollbacks, so `silent` on the lint-clean scenarios is the expected scope boundary of those tools, not a bug in them.");
md.push("- All five cases are self-authored for this bench (no private incident data). The `relevantRules` lists were committed before the first scoring run, but the author saw tool output while writing the cases. One list was changed after that run, in the tools' favor: Squawk's opt-in `ban-new-write-restriction` was added to scenario 1 once we found it. The raw findings below let you apply your own mapping.");
md.push("- The scenarios were shaped to pass the default rules, and that shaping is itself a result. Scenario 1 stops at a validated `CHECK (col IS NOT NULL)` instead of going on to `SET NOT NULL` and dropping the CHECK, because those two statements draw Squawk's `adding-not-nullable-field` and `ban-drop-constraint`. Scenario 3 first widened a `CHECK (status IN ...)`; that needs `DROP CONSTRAINT`, which draws `ban-drop-constraint`, so it now adds a row to a lookup table instead. Neither warning describes the overlap or rollback failure, but a reviewer reading them might look closer.");
md.push("- Squawk's opt-in `ban-new-write-restriction` fires on any new constraint, whatever the order of steps: it also fires on scenario 2's `ADD COLUMN ... NOT NULL DEFAULT 0`, and it would fire on scenario 1 even if the backfill were re-run after the old version stopped. In this run no write was rejected, because the CHECK is added after the old version stops; the failure is `VALIDATE` meeting the NULL rows. Scoring it as `caught` is generous to Squawk.");
md.push("- The linters receive the migration files and the backfill batch SQL (scenarios 1 and 2). Application queries are not linted; they are not SQL migrations.");
md.push("- Failure kinds differ: scenarios 1 and 3 stop safely (a migration fails), scenario 2 corrupts data silently, and cases 04 and 05 produce application query errors.");
md.push("- Scenario 1 is the expand / batched backfill / `CHECK ... NOT VALID` / `VALIDATE` recipe that pgfence's own RULES.md recommends for adding a NOT NULL column. It breaks because old-version inserts arrive after the backfill.");
md.push("- Scenario 2 breaks even without the crash, because old-version inserts are never counted (under-counts). Comments the new version wrote before the job captured its bound can also be counted twice, depending on scheduling. The control run without the crash shows how much the resume adds: compare the over-counted posts with and without it. The control is diagnostic only (it is not checked against `expectBroken`), and its small over-count depends on scheduling.");
md.push("- The rehearsal runs on the Probato engine in `src/` (the same code as the CLI). It uses synthetic data (100k to 2M rows) and three workers per app version. Counts vary run to run; whether each case breaks did not vary across five runs on one machine (macOS, Docker Desktop).");
md.push("- pgfence trace runs here on schema-only containers (no rows, no concurrent traffic). Scenario 3 breaks by the down migration failing, not by silently losing data; making that down pass would require rewriting the new version's values.");
md.push("- Not covered in M0: general-purpose AI code review, Eugene, Atlas, and any public incident reports. See bench/README.md.");
md.push("");
md.push("## Raw findings", "");
for (const { c, sq, sqAll, st, tr } of rows) {
  md.push(`### ${c.id}`, "", `${c.title}. Mechanism: ${c.mechanism}.`, "");
  if (c.relevantRulesNote) md.push(`Note on relevantRules: ${c.relevantRulesNote}`, "");
  for (const [name, s] of [["Squawk (default rules)", sq], ["Squawk (all rules)", sqAll], ["pgfence analyze", st], ["pgfence trace", tr]] as const) {
    md.push(`- ${name}: ${s.findings.length ? "" : "no findings"}`);
    for (const f of s.findings) md.push(`  - \`${f.file}\` \`${f.rule}\` (${f.level}): ${f.message.replace(/\|/g, "\\|")}`);
    for (const e of s.errors) md.push(`  - tool error: ${e}`);
  }
  md.push("");
}
writeFileSync(join(BENCH_DIR, "RESULTS.md"), md.join("\n"));
console.log(md.join("\n"));
