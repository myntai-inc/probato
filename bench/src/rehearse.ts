/**
 * Rehearse every bench case with the Probato engine (src/), the same code the
 * CLI runs. Each case.json is read as a plan whose claims come from its
 * expectations (see src/legacy.ts), and the bench checks that the claims get
 * the expected verdicts:
 *   broken cases   every hazard claim reproduced
 *   fixed variants the safety claim held, and the paired case's hazard (when
 *                  it can be checked) not reproduced
 *
 * Writes bench/out/rehearsal.json (read by score.ts) and a report per case in
 * bench/out/reports/.
 *
 * Usage: node bench/src/rehearse.ts [case-prefix]
 * Env:   PROBATO_DATABASE_URL (a disposable server; DATABASE_URL is not used; default postgres://postgres:probato@localhost:55432/postgres)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadCases, OUT_DIR, type CaseSpec } from "./cases.ts";
import { loadCasePlan } from "../../src/legacy.ts";
import { DEFAULT_DATABASE_URL, rehearse as rehearsePlan, serverAddress, type InvariantResult, type RehearsalResult, type StepResult } from "../../src/engine.ts";
import { markdownReport } from "../../src/report.ts";
import { VERDICT_TEXT, type ClaimResult } from "../../src/claims.ts";
import { describeStep, type FailureExpectation } from "../../src/plan.ts";
import type { PhaseStats } from "../../src/traffic.ts";

/** The M0 result shape, kept so score.ts and earlier outputs stay comparable. */
export interface CaseResult {
  id: string;
  title: string;
  steps: StepResult[];
  traffic: Record<"old" | "new", Record<number, PhaseStats>>;
  invariants: InvariantResult[];
  expectations: { expectation: FailureExpectation; observed: boolean }[];
  broken: boolean;
  /** For expectClean variants: every step ok, no app query error, every invariant holds. */
  clean: boolean;
  expectClean: boolean;
  postgres: string;
  finishedAt: string;
  error?: string;
  control?: { description: string; invariants: InvariantResult[] };
  claims: ClaimResult[];
  /** Every claim got the verdict the bench expects. */
  claimsAsExpected: boolean;
}

export function expectedVerdict(c: CaseSpec, claim: ClaimResult): ClaimResult["verdict"] {
  if (claim.kind === "safety") return "held";
  return c.expectClean ? "not-reproduced" : "reproduced";
}

function toCaseResult(c: CaseSpec, r: RehearsalResult): CaseResult {
  const hazard = r.claims.find((x) => x.id === "hazard");
  const expectations = (hazard?.checks ?? []).map((x) => ({ expectation: x.check as FailureExpectation, observed: x.status === "observed" }));
  return {
    id: c.id,
    title: c.title,
    steps: r.steps,
    traffic: r.traffic,
    invariants: r.invariants,
    expectations,
    broken: !c.expectClean && hazard?.verdict === "reproduced" && !r.invariants.some((i) => i.error),
    clean: r.clean,
    expectClean: Boolean(c.expectClean),
    postgres: r.conditions?.postgres ?? "?",
    finishedAt: r.finishedAt,
    error: r.error,
    claims: r.claims,
    claimsAsExpected: r.claims.length > 0 && r.claims.every((x) => x.verdict === expectedVerdict(c, x)),
  };
}

export const asExpected = (r: CaseResult) => (r.expectClean ? r.clean : r.broken) && r.claimsAsExpected;

export function outcome(r: CaseResult): string {
  if (r.expectClean) return r.clean ? "PASSED (fixed variant, as expected)" : "DID NOT PASS (fixed variant expected to pass)";
  return r.broken ? "BROKEN (all expected failures observed)" : "NOT BROKEN as expected";
}

export function printResult(r: CaseResult): void {
  console.log(`\n=== ${r.id}: ${r.title}`);
  if (r.error) console.log(`  rehearsal stopped early: ${r.error}`);
  for (const s of r.steps) {
    const line = `  [${s.index}] ${describeStep(s.step)} - ${s.ok ? "ok" : "FAILED"} (${s.ms}ms)`;
    console.log(line + (s.error ? `\n        ${s.error}` : "") + (s.detail ? `\n        ${s.detail}` : ""));
  }
  for (const v of ["old", "new"] as const) {
    for (const [p, s] of Object.entries(r.traffic[v])) {
      if (!s.ok && !s.errors) continue;
      console.log(`  traffic ${v} @step ${p}: ok=${s.ok} errors=${s.errors} maxLatency=${s.maxLatencyMs}ms`);
      for (const [k, n] of Object.entries(s.errorSamples)) console.log(`        ${n}x ${k}`);
    }
  }
  for (const i of r.invariants) console.log(`  invariant "${i.name}": ${i.error ? "QUERY FAILED" : i.ok ? "holds" : "VIOLATED"} - ${i.detail}`);
  for (const i of r.control?.invariants ?? []) console.log(`  control (${r.control!.description}): "${i.name}": ${i.ok ? "holds" : "VIOLATED"} - ${i.detail}`);
  for (const c of r.claims) console.log(`  claim ${c.id} (${c.kind}): ${VERDICT_TEXT[c.verdict]}`);
  console.log(`  => ${outcome(r)}${r.claimsAsExpected ? "" : "; claims did NOT get the expected verdicts"}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cases = loadCases(process.argv[2]);
  if (!cases.length) {
    console.error(`no case.json found${process.argv[2] ? ` for prefix "${process.argv[2]}"` : ""} in the cases folder`);
    process.exit(1);
  }
  const databaseUrl = process.env.PROBATO_DATABASE_URL?.trim() || DEFAULT_DATABASE_URL;
  const reports = join(OUT_DIR, "reports");
  mkdirSync(reports, { recursive: true });
  console.log(`rehearsing on ${serverAddress(databaseUrl)} (each case's probato_* database is dropped and recreated)`);
  const results: CaseResult[] = [];
  for (const c of cases) {
    const plan = loadCasePlan(c.dir);
    const raw = await rehearsePlan(plan, { databaseUrl });
    writeFileSync(join(reports, `${c.id}.md`), markdownReport(plan, raw));
    writeFileSync(join(reports, `${c.id}.json`), JSON.stringify(raw, null, 2) + "\n");
    const r = toCaseResult(c, raw);
    if (c.control?.dropCrash) {
      // Diagnostic only: the same run without the crash, to separate what the resume adds.
      const steps = plan.steps.map((s) => ("backfill" in s ? { ...s, backfill: { ...s.backfill, crashAfterBatch: undefined } } : s));
      const ctl = await rehearsePlan({ ...plan, steps, claims: [] }, { databaseUrl, dbSuffix: "_control" });
      r.control = { description: c.control.description, invariants: ctl.invariants };
    }
    printResult(r);
    results.push(r);
  }
  writeFileSync(join(OUT_DIR, "rehearsal.json"), JSON.stringify(results, null, 2));
  const bad = results.filter((r) => !r.expectClean);
  const fixed = results.filter((r) => r.expectClean);
  const claims = results.flatMap((r) => r.claims);
  console.log(`\n${bad.filter((r) => r.broken).length}/${bad.length} cases broke as expected; ${fixed.filter((r) => r.clean).length}/${fixed.length} fixed variants passed; ${results.filter((r) => r.claimsAsExpected).length}/${results.length} cases' claims (${claims.length} in all) got the expected verdicts`);
  console.log(`reports: ${reports}`);
  process.exitCode = results.every(asExpected) ? 0 : 1;
}
