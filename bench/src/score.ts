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

type Verdict = "caught" | "noted-low" | "flagged-other" | "silent" | "tool-error";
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

const FLAG_RISKS = new Set(["MEDIUM", "HIGH", "CRITICAL"]);

function verdict(findings: Finding[], relevant: string[], errors: string[]): Verdict {
  const flagged = findings.filter((f) => f.level !== "LOW" && f.level !== "SAFE");
  if (flagged.some((f) => relevant.includes(f.rule))) return "caught";
  if (findings.some((f) => relevant.includes(f.rule))) return "noted-low";
  if (errors.length) return "tool-error";
  if (flagged.length) return "flagged-other";
  return "silent";
}

function squawk(c: CaseSpec): ToolScore {
  const files = migrationFiles(c).map((f) => join(c.dir, f));
  const out = run("squawk", ["--reporter", "json", "--pg-version", `${PG_VERSION}.0`, "--assume-in-transaction", ...files]);
  const findings: Finding[] = (JSON.parse(out || "[]") as any[]).map((v) => ({
    file: String(v.file).split("/").pop()!,
    rule: v.rule_name,
    level: String(v.level).toLowerCase(),
    message: v.message,
  }));
  return { verdict: verdict(findings, c.relevantRules.squawk, []), findings, errors: [] };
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
  const files = migrationFiles(c).map((f) => join(c.dir, f));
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
  const failed = r.steps.filter((s) => !s.ok).map((s) => `${"migrate" in s.step ? s.step.migrate.split("/").pop() : "step"} failed`);
  const inv = r.invariants.filter((i) => !i.ok).map((i) => i.detail);
  const errs = (["old", "new"] as const).flatMap((v) => {
    const n = Object.values(r.traffic[v]).reduce((a, s) => a + s.errors, 0);
    return n ? [`${n} ${v}-app query errors`] : [];
  });
  return `${r.broken ? "**breaks**" : "does not break"}: ${[...failed, ...errs, ...inv].join("; ") || "no failure observed"}`;
}

const cell = (s: ToolScore) => {
  const rules = [...new Set(s.findings.filter((f) => f.level !== "LOW" && f.level !== "SAFE").map((f) => f.rule))];
  const low = [...new Set(s.findings.filter((f) => f.level === "LOW" || f.level === "SAFE").map((f) => f.rule))];
  const parts = [`**${s.verdict}**`];
  if (rules.length) parts.push(rules.map((r) => `\`${r}\``).join(", "));
  if (low.length) parts.push(`LOW: ${low.map((r) => `\`${r}\``).join(", ")}`);
  if (s.errors.length) parts.push(`${s.errors.length} tool errors`);
  return parts.join("<br>");
};

const rehearsalPath = join(OUT_DIR, "rehearsal.json");
if (!existsSync(rehearsalPath)) throw new Error("run `node bench/src/rehearse.ts` first");
const rehearsal: CaseResult[] = JSON.parse(readFileSync(rehearsalPath, "utf8"));
const versions = {
  squawk: run("squawk", ["--version"]).trim(),
  pgfence: run("pgfence", ["--version"]).trim(),
  postgres: rehearsal[0]?.postgres ?? "?",
  node: process.version,
};

const rows = loadCases().map((c) => {
  console.error(`scoring ${c.id} ...`);
  return { c, r: rehearsal.find((x) => x.id === c.id), sq: squawk(c), st: pgfenceStatic(c), tr: pgfenceTrace(c) };
});
writeFileSync(join(OUT_DIR, "score.json"), JSON.stringify(rows.map(({ c, r, sq, st, tr }) => ({ id: c.id, broken: r?.broken, squawk: sq, pgfenceStatic: st, pgfenceTrace: tr })), null, 2));

const md: string[] = [];
md.push("# M0 bench results", "");
md.push(`Generated by \`npm run bench\` on ${new Date().toISOString().slice(0, 10)}. Tools: ${versions.squawk}, pgfence ${versions.pgfence}; rehearsal on PostgreSQL ${versions.postgres}; Node ${versions.node}.`, "");
md.push("Verdicts: **caught** = the tool reported a rule that names this case's failure mechanism (rules declared per case in `relevantRules` of `case.json`, before scoring); **noted-low** = that rule appeared but the tool rated it LOW/SAFE; **flagged-other** = the tool warned (Squawk warning, pgfence MEDIUM+ or policy) about something else; **silent** = nothing above LOW; **tool-error** = the tool could not analyze the case.", "");
md.push("| Case | Lint-clean scenario? | Rehearsal (old/new overlap, interrupted backfill, rollback) | Squawk | pgfence analyze | pgfence trace |");
md.push("|:--|:--|:--|:--|:--|:--|");
for (const { c, r, sq, st, tr } of rows) {
  md.push(`| \`${c.id}\` | ${c.scenario ? `yes (scenario ${c.scenario})` : "no (control)"} | ${rehearsalSummary(r)} | ${cell(sq)} | ${cell(st)} | ${cell(tr)} |`);
}
md.push("");
const lintClean = rows.filter((x) => x.c.lintClean);
const control = rows.filter((x) => !x.c.lintClean);
const count = (xs: typeof rows, k: "sq" | "st" | "tr") => xs.filter((x) => x[k].verdict === "caught").length;
md.push("## Summary", "");
md.push(`- Lint-clean scenarios (${lintClean.length}): rehearsal broke ${lintClean.filter((x) => x.r?.broken).length}/${lintClean.length}; Squawk caught ${count(lintClean, "sq")}/${lintClean.length}; pgfence analyze caught ${count(lintClean, "st")}/${lintClean.length}; pgfence trace caught ${count(lintClean, "tr")}/${lintClean.length}.`);
md.push(`- Control cases (${control.length}): rehearsal broke ${control.filter((x) => x.r?.broken).length}/${control.length}; Squawk caught ${count(control, "sq")}/${control.length}; pgfence analyze caught ${count(control, "st")}/${control.length}; pgfence trace caught ${count(control, "tr")}/${control.length}.`);
md.push("");
md.push("## Reading these results", "");
md.push("- Squawk and pgfence check each statement for lock and compatibility hazards. Neither claims to model application versions, job interruptions or rollbacks, so `silent` on the lint-clean scenarios is the expected scope boundary of those tools, not a bug in them.");
md.push("- All five cases are self-authored for this bench (no private incident data). The `relevantRules` mapping was written by the same author; the raw findings below let you apply your own mapping.");
md.push("- The rehearsal driver here is a bench harness, not the Probato CLI. It uses synthetic data (100k to 2M rows) and three workers per app version. Counts vary run to run; whether each case breaks did not vary across five runs on one machine (macOS, Docker Desktop).");
md.push("- pgfence trace runs here on schema-only containers (no rows, no concurrent traffic). Scenario 3 breaks by the down migration failing, not by silently losing data; making that down pass would require rewriting the new version's values.");
md.push("- Not covered in M0: general-purpose AI code review, Eugene, Atlas, and any public incident reports. See bench/README.md.");
md.push("");
md.push("## Raw findings", "");
for (const { c, sq, st, tr } of rows) {
  md.push(`### ${c.id}`, "", `${c.title}. Mechanism: ${c.mechanism}.`, "");
  for (const [name, s] of [["Squawk", sq], ["pgfence analyze", st], ["pgfence trace", tr]] as const) {
    md.push(`- ${name}: ${s.findings.length ? "" : "no findings"}`);
    for (const f of s.findings) md.push(`  - \`${f.file}\` \`${f.rule}\` (${f.level}): ${f.message.replace(/\|/g, "\\|")}`);
    for (const e of s.errors) md.push(`  - tool error: ${e}`);
  }
  md.push("");
}
writeFileSync(join(BENCH_DIR, "RESULTS.md"), md.join("\n"));
console.log(md.join("\n"));
