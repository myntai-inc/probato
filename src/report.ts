/** Markdown report for one rehearsal. The JSON report is the RehearsalResult itself. */
import { describeStep, type Plan } from "./plan.ts";
import { VERDICT_TEXT, type CheckResult } from "./claims.ts";
import type { RehearsalResult } from "./engine.ts";

/**
 * What a rehearsal on a disposable local Postgres never reproduces. Always
 * printed, so a "held" or "not reproduced" verdict is never read without them.
 */
export function notReproduced(plan: Plan, r: RehearsalResult): string[] {
  const c = r.conditions;
  const rows = c?.tables.length ? c.tables.map((t) => `${t.name} ${t.rows.toLocaleString("en-US")}`).join(", ") : "unknown";
  const t = plan.traffic;
  return [
    `Real row counts and value distribution: the data is the synthetic seed (rows at the end of the rehearsal: ${rows}). Table and index sizes, bloat, skew, NULL rates and hot rows in production can change timings and outcomes.`,
    `Real traffic shape: each app version is ${t.workers} connection(s) looping over its listed queries with ${t.pauseMs}ms pauses (statement_timeout ${t.statementTimeoutMs}ms, lock_timeout ${t.lockTimeoutMs}ms). Production request rates, query mix, peaks, long requests and background jobs are not reproduced.`,
    "Replicas: there is no streaming or logical replica, so replication lag, replica query conflicts and WAL volume are not measured.",
    `Extensions: only those the schema creates are installed (${c?.extensions.length ? c.extensions.join(", ") : "none"}). Production extensions, triggers added outside the schema file, and audit or logging hooks are absent.`,
    "Connection pooling: the app versions connect directly. A pooler (for example PgBouncer in transaction mode) changes session settings, prepared statements, advisory locks and how waiting clients pile up.",
    `Host and server: PostgreSQL ${c?.postgres ?? "unknown"} as configured for this rehearsal, on this machine. Timing-dependent results (lock waits, index builds, timeouts) depend on the host and configuration.`,
    "Other sessions: autovacuum, long transactions and other jobs are not simulated, except where the plan has a `hold` step.",
    ...plan.notReproduced,
  ];
}

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

function checkName(c: CheckResult["check"]): string {
  const [k, v] = Object.entries(c)[0]!;
  if (typeof v === "string") return `${k} \`${v}\``;
  if (v === true) return k;
  const o = v as { version: string; afterStep?: number | string; codes?: string[] };
  return `${k} (${o.version} app${o.afterStep !== undefined ? `, from step ${o.afterStep}` : ""}${o.codes ? `, ${o.codes.join("/")}` : ""})`;
}

export function markdownReport(plan: Plan, r: RehearsalResult): string {
  const md: string[] = [];
  md.push(`# Probato rehearsal: ${plan.title}`, "");
  md.push(`Plan \`${plan.name}\`, rehearsed ${r.startedAt} to ${r.finishedAt} on PostgreSQL ${r.conditions?.postgres ?? "?"} (database \`${r.database}\` on \`${r.server}\`).`, "");
  if (r.error) md.push(`**The rehearsal stopped early:** ${esc(r.error)}`, "");

  md.push("## Claims", "");
  if (!r.claims.length) md.push("The plan lists no claims.", "");
  else {
    md.push("| Claim | Kind | Source | Verdict |", "|:--|:--|:--|:--|");
    for (const c of r.claims) md.push(`| \`${c.id}\`: ${esc(c.statement)} | ${c.kind} | ${esc(c.source)} | **${VERDICT_TEXT[c.verdict]}** |`);
    md.push("");
    for (const c of r.claims) {
      md.push(`### \`${c.id}\`: ${VERDICT_TEXT[c.verdict]}`, "", `${c.statement} (${c.kind}; source: ${c.source})`, "");
      for (const x of c.checks) md.push(`- ${checkName(x.check)}: **${x.status}**. ${x.evidence}`);
      md.push("");
    }
  }

  md.push("## Conditions not reproduced", "");
  md.push("A verdict above holds only under the conditions of this rehearsal. These were not reproduced:", "");
  for (const n of r.notReproduced) md.push(`- ${n}`);
  md.push("");

  md.push("## Steps", "", "| # | Step | Result | Time | Detail |", "|--:|:--|:--|--:|:--|");
  for (const s of r.steps) {
    md.push(`| ${s.index} | ${esc(describeStep(s.step))} | ${s.ok ? "ok" : "**failed**"} | ${s.ms}ms | ${esc([s.error, s.detail].filter(Boolean).join(" / "))} |`);
  }
  md.push("");

  md.push("## App traffic", "", "Counts are per step, attributed to the step that was running when each query started.", "");
  md.push("| Version | Step | Queries ok | Errors | Max latency | Error samples |", "|:--|--:|--:|--:|--:|:--|");
  for (const v of ["old", "new"] as const) {
    for (const [p, s] of Object.entries(r.traffic[v])) {
      const samples = Object.entries(s.errorSamples).map(([k, n]) => `${n}x ${k}`).join("; ");
      md.push(`| ${v} | ${p} | ${s.ok} | ${s.errors} | ${s.maxLatencyMs}ms | ${esc(samples)} |`);
    }
  }
  md.push("");

  md.push("## Invariants", "");
  if (!r.invariants.length) md.push("None.");
  for (const i of r.invariants) {
    md.push(`- \`${i.name}\`${i.atStep !== undefined ? ` (at step ${i.atStep})` : " (at the end)"}: ${i.error ? "**query failed**" : i.ok ? "holds" : "**violated**"}. ${i.detail}`);
  }
  md.push("");
  return md.join("\n");
}
