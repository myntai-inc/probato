/**
 * Judge each claim against what the rehearsal observed.
 *
 * Hazard claims ("this breaks") list expected failures:
 *   reproduced      every expected failure was observed
 *   not-reproduced  at least one was not observed under these conditions
 * Safety claims ("this is safe") list conditions:
 *   held            every condition held
 *   refuted         at least one condition was violated
 * Either kind is `inconclusive` when the rehearsal cannot decide: it crashed,
 * an invariant query failed, an app version ran no queries in the window, or
 * an app version already had errors before the window opened. Either kind is
 * also inconclusive when a step it does not name failed (a safety claim is
 * still refuted if one of its conditions was violated).
 */
import { describeStep, stepIndex, type Claim, type FailureExpectation, type Plan, type SafetyCondition, type Version } from "./plan.ts";
import type { RehearsalResult } from "./engine.ts";
import type { PhaseStats } from "./traffic.ts";

export type Verdict = "reproduced" | "not-reproduced" | "held" | "refuted" | "inconclusive";

/** observed / not-observed for hazard expectations, holds / violated for safety conditions. */
export type CheckStatus = "observed" | "not-observed" | "holds" | "violated" | "inconclusive";

export interface CheckResult {
  check: FailureExpectation | SafetyCondition;
  status: CheckStatus;
  evidence: string;
}

export interface ClaimResult {
  id: string;
  kind: Claim["kind"];
  source: string;
  statement: string;
  verdict: Verdict;
  checks: CheckResult[];
}

export const VERDICT_TEXT: Record<Verdict, string> = {
  reproduced: "Reproduced",
  "not-reproduced": "Not reproduced under these conditions",
  held: "Safety claim held under these conditions",
  refuted: "Safety claim refuted",
  inconclusive: "Inconclusive",
};

function windowStats(r: RehearsalResult, v: Version, from: number) {
  const entries = Object.entries(r.traffic[v]).map(([p, s]) => [Number(p), s] as [number, PhaseStats]);
  const inWin = entries.filter(([p]) => p >= from);
  const before = entries.filter(([p]) => p < from);
  const sum = (xs: [number, PhaseStats][], k: "ok" | "errors") => xs.reduce((a, [, s]) => a + s[k], 0);
  const samples: Record<string, number> = {};
  for (const [, s] of inWin) for (const [k, n] of Object.entries(s.errorSamples)) samples[k] = (samples[k] ?? 0) + n;
  return { ok: sum(inWin, "ok"), errors: sum(inWin, "errors"), errorsBefore: sum(before, "errors"), samples };
}

const topSamples = (samples: Record<string, number>, keep: (k: string) => boolean = () => true) =>
  Object.entries(samples)
    .filter(([k]) => keep(k))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, n]) => `${n}x ${k}`)
    .join("; ");

function stepLabel(plan: Plan, i: number) {
  return `step ${i} (${describeStep(plan.steps[i]!)})`;
}

function migrationSteps(r: RehearsalResult, file: string) {
  return r.steps.filter((s) => "migrate" in s.step && s.step.migrate === file);
}

function invariantResults(r: RehearsalResult, name: string) {
  return r.invariants.filter((i) => i.name === name);
}

/** "at step 3" or "at the end": an invariant checked by a `check` step is not evaluated again at the end. */
const when = (i: { atStep?: number }) => (i.atStep !== undefined ? `at step ${i.atStep}` : "at the end");

function judgeFailure(plan: Plan, r: RehearsalResult, e: FailureExpectation): CheckResult {
  if ("migrationFailed" in e) {
    const runs = migrationSteps(r, e.migrationFailed);
    const failed = runs.find((s) => !s.ok);
    if (failed) return { check: e, status: "observed", evidence: `${e.migrationFailed} failed at step ${failed.index}: ${failed.error}` };
    if (!runs.length) return { check: e, status: "inconclusive", evidence: `${e.migrationFailed} never ran` };
    return { check: e, status: "not-observed", evidence: `${e.migrationFailed} succeeded (${runs.map((s) => `${s.ms}ms`).join(", ")})` };
  }
  if ("invariantFailed" in e) {
    const res = invariantResults(r, e.invariantFailed);
    // A query that could not run says nothing about the data, so it never counts as the expected failure.
    const err = res.find((i) => i.error);
    if (err) return { check: e, status: "inconclusive", evidence: `"${e.invariantFailed}": ${err.detail}` };
    const bad = res.find((i) => !i.ok);
    if (bad) return { check: e, status: "observed", evidence: `"${e.invariantFailed}" violated ${when(bad)}: ${bad.detail}` };
    if (!res.length) return { check: e, status: "inconclusive", evidence: `"${e.invariantFailed}" was never evaluated` };
    return { check: e, status: "not-observed", evidence: `"${e.invariantFailed}" holds: ${res.map((i) => `${i.detail} (${when(i)})`).join("; ")}` };
  }
  const { version, codes } = e.queryErrors;
  const from = stepIndex(plan, e.queryErrors.afterStep);
  const w = windowStats(r, version, from);
  // Connection-level samples ("connection: ...") are not query errors and are not counted in `errors`.
  const match = (k: string) => !k.startsWith("connection: ") && (!codes || codes.some((code) => k.includes(`: ${code} `)));
  const matching = codes ? Object.entries(w.samples).filter(([k]) => match(k)).reduce((a, [, n]) => a + n, 0) : w.errors;
  const codeText = codes ? ` with ${codes.join("/")}` : "";
  // Errors must appear only from the step on: a noisy baseline means the queries themselves are broken.
  if (w.errorsBefore > 0) {
    return { check: e, status: "inconclusive", evidence: `${version} app already had ${w.errorsBefore} query errors before ${stepLabel(plan, from)}` };
  }
  if (matching > 0) {
    return { check: e, status: "observed", evidence: `${version} app: ${matching} query errors${codeText} from ${stepLabel(plan, from)} on (${w.ok} ok). ${topSamples(w.samples, match)}` };
  }
  if (w.ok + w.errors === 0) return { check: e, status: "inconclusive", evidence: `${version} app ran no queries from ${stepLabel(plan, from)} on` };
  return {
    check: e,
    status: "not-observed",
    evidence: `${version} app: ${w.ok} queries ok and ${w.errors} errors from ${stepLabel(plan, from)} on, none${codeText}${w.errors ? `: ${topSamples(w.samples)}` : ""}`,
  };
}

function judgeSafety(plan: Plan, r: RehearsalResult, c: SafetyCondition): CheckResult {
  if ("migrationSucceeded" in c) {
    const runs = migrationSteps(r, c.migrationSucceeded);
    const failed = runs.find((s) => !s.ok);
    if (failed) return { check: c, status: "violated", evidence: `${c.migrationSucceeded} failed at step ${failed.index}: ${failed.error}` };
    if (!runs.length) return { check: c, status: "inconclusive", evidence: `${c.migrationSucceeded} never ran` };
    return { check: c, status: "holds", evidence: `${c.migrationSucceeded} succeeded (${runs.map((s) => `${s.ms}ms${s.detail ? `, ${s.detail}` : ""}`).join("; ")})` };
  }
  if ("invariantHolds" in c) {
    const res = invariantResults(r, c.invariantHolds);
    const bad = res.find((i) => !i.ok && !i.error);
    if (bad) return { check: c, status: "violated", evidence: `"${c.invariantHolds}" violated ${when(bad)}: ${bad.detail}` };
    const err = res.find((i) => i.error);
    if (err) return { check: c, status: "inconclusive", evidence: `"${c.invariantHolds}": ${err.detail}` };
    if (!res.length) return { check: c, status: "inconclusive", evidence: `"${c.invariantHolds}" was never evaluated` };
    return { check: c, status: "holds", evidence: `"${c.invariantHolds}" holds: ${res.map((i) => `${i.detail} (${when(i)})`).join("; ")}` };
  }
  if ("noQueryErrors" in c) {
    const { version } = c.noQueryErrors;
    const from = c.noQueryErrors.afterStep === undefined ? 0 : stepIndex(plan, c.noQueryErrors.afterStep);
    const w = windowStats(r, version, from);
    const where = from === 0 ? "during the rehearsal" : `from ${stepLabel(plan, from)} on`;
    // As for hazards: errors before the window mean the queries were already broken, so the window says nothing.
    if (w.errorsBefore > 0) {
      return { check: c, status: "inconclusive", evidence: `${version} app already had ${w.errorsBefore} query errors before ${stepLabel(plan, from)}` };
    }
    if (w.errors > 0) return { check: c, status: "violated", evidence: `${version} app: ${w.errors} query errors ${where} (${w.ok} ok). ${topSamples(w.samples)}` };
    // Zero errors from zero queries proves nothing.
    if (w.ok === 0) return { check: c, status: "inconclusive", evidence: `${version} app ran no queries ${where}` };
    return { check: c, status: "holds", evidence: `${version} app: ${w.ok} queries ${where}, 0 errors` };
  }
  // allClean
  const problems: string[] = [];
  for (const s of r.steps) if (!s.ok) problems.push(`step ${s.index} failed: ${s.error}`);
  for (const i of r.invariants) if (!i.ok && !i.error) problems.push(`"${i.name}" violated: ${i.detail}`);
  for (const v of ["old", "new"] as const) {
    const w = windowStats(r, v, 0);
    if (w.errors) problems.push(`${v} app: ${w.errors} query errors. ${topSamples(w.samples)}`);
  }
  if (problems.length) return { check: c, status: "violated", evidence: problems.join(" | ") };
  const gaps: string[] = [];
  if (r.error) gaps.push(`rehearsal stopped: ${r.error}`);
  for (const i of r.invariants) if (i.error) gaps.push(`"${i.name}": ${i.detail}`);
  for (const v of r.trafficStarted) if (windowStats(r, v, 0).ok === 0) gaps.push(`${v} app ran no queries`);
  if (gaps.length) return { check: c, status: "inconclusive", evidence: gaps.join(" | ") };
  const q = r.trafficStarted.map((v) => `${v} app ${windowStats(r, v, 0).ok} queries`).join(", ");
  return {
    check: c,
    status: "holds",
    evidence: `${r.steps.length} steps ok, ${r.invariants.length} invariants hold, 0 app query errors${q ? ` (${q})` : ""}`,
  };
}

export function judgeClaims(plan: Plan, r: RehearsalResult): ClaimResult[] {
  return plan.claims.map((claim) => {
    const base = { id: claim.id, kind: claim.kind, source: claim.source, statement: claim.statement };
    if (r.error) {
      const checks = (claim.expect as (FailureExpectation | SafetyCondition)[]).map((check) => ({
        check,
        status: "inconclusive" as const,
        evidence: `the rehearsal stopped early: ${r.error}`,
      }));
      return { ...base, verdict: "inconclusive" as const, checks };
    }
    if (claim.kind === "hazard") {
      let checks = claim.expect.map((e) => judgeFailure(plan, r, e));
      // A step the claim does not name failed (a backfill, a hold's COMMIT, a migration
      // that should have succeeded): what was observed may come from that failure, not
      // from the mechanism the claim describes, so the rehearsal cannot decide.
      const named = new Set(claim.expect.flatMap((e) => ("migrationFailed" in e ? [e.migrationFailed] : [])));
      const unexpected = r.steps.filter((s) => !s.ok && !("migrate" in s.step && named.has(s.step.migrate)));
      if (unexpected.length) {
        const why = unexpected.map((s) => `${stepLabel(plan, s.index)} failed, which this claim does not name: ${s.error}`).join(" | ");
        checks = checks.map((x) => (x.status === "inconclusive" ? x : { ...x, status: "inconclusive" as const, evidence: `${x.evidence}; but ${why}` }));
      }
      const verdict: Verdict = checks.every((x) => x.status === "observed")
        ? "reproduced"
        : checks.some((x) => x.status === "not-observed")
          ? "not-reproduced"
          : "inconclusive";
      return { ...base, verdict, checks };
    }
    let checks = claim.expect.map((c) => judgeSafety(plan, r, c));
    // Likewise, a step the claim does not name failed: the procedure that ran is not the
    // one claimed safe. A violation still refutes; nothing can be "held".
    const succeeded = new Set(claim.expect.flatMap((c) => ("migrationSucceeded" in c ? [c.migrationSucceeded] : [])));
    const failedOther = r.steps.filter((s) => !s.ok && !("migrate" in s.step && succeeded.has(s.step.migrate)));
    if (failedOther.length) {
      const why = failedOther.map((s) => `${stepLabel(plan, s.index)} failed, which this claim does not name: ${s.error}`).join(" | ");
      checks = checks.map((x) => (x.status === "holds" ? { ...x, status: "inconclusive" as const, evidence: `${x.evidence}; but ${why}` } : x));
    }
    const verdict: Verdict = checks.some((x) => x.status === "violated")
      ? "refuted"
      : checks.some((x) => x.status === "inconclusive")
        ? "inconclusive"
        : "held";
    return { ...base, verdict, checks };
  });
}
