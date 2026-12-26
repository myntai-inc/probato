/** Offline tests for claim verdicts and plan validation: node --test src/ */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeClaims } from "./claims.ts";
import { PlanError, validatePlan, type Claim, type Plan } from "./plan.ts";
import { DEFAULT_TRAFFIC, type PhaseStats } from "./traffic.ts";
import { DEFAULT_DATABASE_URL, serverAddress, transactionLimit, type RehearsalResult, type StepResult } from "./engine.ts";
import { markdownReport } from "./report.ts";

function fixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "probato-test-"));
  mkdirSync(join(dir, "m"));
  for (const f of ["schema.sql", "q.sql", "m/01.sql"]) writeFileSync(join(dir, f), "SELECT 1;\n");
  return dir;
}

function plan(claims: Claim[], dir = fixtureDir()): Plan {
  return {
    name: "t",
    title: "t",
    dir,
    schema: "schema.sql",
    queries: { old: "q.sql" },
    traffic: { ...DEFAULT_TRAFFIC },
    steps: [{ traffic: "old", action: "start" }, { name: "mig", migrate: "m/01.sql" }, { traffic: "old", action: "stop" }],
    invariants: [{ name: "inv", sql: "SELECT true AS ok" }],
    claims,
    notReproduced: [],
  };
}

const stats = (ok: number, errors: number, samples: Record<string, number> = {}): PhaseStats => ({ ok, errors, maxLatencyMs: 1, errorSamples: samples });

function result(p: Plan, over: Partial<RehearsalResult> = {}): RehearsalResult {
  return {
    plan: { name: p.name, title: p.title, dir: p.dir },
    database: "x",
    server: "localhost:55432",
    startedAt: "",
    finishedAt: "",
    steps: p.steps.map((step, index) => ({ index, step, ok: true, ms: 1 })),
    traffic: { old: { 0: stats(10, 0), 1: stats(10, 0) }, new: {} },
    trafficStarted: ["old"],
    invariants: [{ name: "inv", ok: true, detail: "fine" }],
    claims: [],
    notReproduced: [],
    clean: true,
    ...over,
  };
}

const hazard = (expect: Extract<Claim, { kind: "hazard" }>["expect"]): Claim => ({ id: "h", kind: "hazard", source: "s", statement: "x", expect });
const safety = (expect: Extract<Claim, { kind: "safety" }>["expect"]): Claim => ({ id: "s", kind: "safety", source: "s", statement: "x", expect });

test("hazard: every expected failure observed -> reproduced", () => {
  const p = plan([hazard([{ migrationFailed: "m/01.sql" }, { invariantFailed: "inv" }])]);
  const r = result(p, {
    steps: p.steps.map((step, index) => ({ index, step, ok: index !== 1, ms: 1, error: index === 1 ? "23514 check violated" : undefined })),
    invariants: [{ name: "inv", ok: false, detail: "3 bad rows" }],
  });
  assert.equal(judgeClaims(p, r)[0]!.verdict, "reproduced");
});

test("hazard: a failed step the claim does not name makes it inconclusive, never reproduced", () => {
  const p = plan([hazard([{ invariantFailed: "inv" }])]);
  const r = result(p, {
    steps: p.steps.map((step, index) => ({ index, step, ok: index !== 1, ms: 1, error: index === 1 ? "42601 syntax error" : undefined })),
    invariants: [{ name: "inv", ok: false, detail: "3 bad rows" }],
  });
  const [c] = judgeClaims(p, r);
  assert.equal(c!.verdict, "inconclusive");
  assert.match(c!.checks[0]!.evidence, /step 1 .* failed, which this claim does not name: 42601/);
});

test("hazard: one of two observed -> not reproduced", () => {
  const p = plan([hazard([{ migrationFailed: "m/01.sql" }, { invariantFailed: "inv" }])]);
  const r = result(p, { invariants: [{ name: "inv", ok: false, detail: "3 bad rows" }] });
  const [c] = judgeClaims(p, r);
  assert.equal(c!.verdict, "not-reproduced");
  assert.deepEqual(c!.checks.map((x) => x.status), ["not-observed", "observed"]);
});

test("hazard: a failed invariant query is inconclusive, never reproduced", () => {
  const p = plan([hazard([{ invariantFailed: "inv" }])]);
  const r = result(p, { invariants: [{ name: "inv", ok: false, error: true, detail: "invariant query failed: 42P01" }] });
  assert.equal(judgeClaims(p, r)[0]!.verdict, "inconclusive");
});

test("hazard: query errors before the window make the claim inconclusive", () => {
  const p = plan([hazard([{ queryErrors: { version: "old", afterStep: "mig" } }])]);
  const r = result(p, { traffic: { old: { 0: stats(5, 2, { "q: 42703 no column": 2 }), 1: stats(5, 4, { "q: 42703 no column": 4 }) }, new: {} } });
  assert.equal(judgeClaims(p, r)[0]!.verdict, "inconclusive");
});

test("hazard: SQLSTATE filter applies to the errors in the window", () => {
  const p = plan([hazard([{ queryErrors: { version: "old", afterStep: 1, codes: ["55P03"] } }])]);
  const other = result(p, { traffic: { old: { 0: stats(5, 0), 1: stats(5, 3, { "q: 57014 timeout": 3 }) }, new: {} } });
  assert.equal(judgeClaims(p, other)[0]!.verdict, "not-reproduced");
  const match = result(p, { traffic: { old: { 0: stats(5, 0), 1: stats(5, 3, { "q: 55P03 lock timeout": 3 }) }, new: {} } });
  assert.equal(judgeClaims(p, match)[0]!.verdict, "reproduced");
});

test("safety: query errors before the window make noQueryErrors inconclusive, not refuted or held", () => {
  const p = plan([safety([{ noQueryErrors: { version: "old", afterStep: "mig" } }])]);
  const noisy = result(p, { traffic: { old: { 0: stats(5, 2, { "q: 42703 no column": 2 }), 1: stats(5, 4, { "q: 42703 no column": 4 }) }, new: {} } });
  assert.equal(judgeClaims(p, noisy)[0]!.verdict, "inconclusive");
  const recovered = result(p, { traffic: { old: { 0: stats(5, 2, { "q: 42703 no column": 2 }), 1: stats(5, 0) }, new: {} } });
  assert.equal(judgeClaims(p, recovered)[0]!.verdict, "inconclusive");
});

test("safety: a failed step the claim does not name makes it inconclusive, never held", () => {
  const p = plan([safety([{ invariantHolds: "inv" }])]);
  const failed = p.steps.map((step, index) => ({ index, step, ok: index !== 1, ms: 1, error: index === 1 ? "42601 syntax error" : undefined }));
  const [c] = judgeClaims(p, result(p, { steps: failed }));
  assert.equal(c!.verdict, "inconclusive");
  assert.match(c!.checks[0]!.evidence, /failed, which this claim does not name: 42601/);
  const violated = result(p, { steps: failed, invariants: [{ name: "inv", ok: false, detail: "3 bad rows" }] });
  assert.equal(judgeClaims(p, violated)[0]!.verdict, "refuted");
});

test("safety: no query errors from zero queries is inconclusive, not held", () => {
  const p = plan([safety([{ noQueryErrors: { version: "old", afterStep: "mig" } }])]);
  const r = result(p, { traffic: { old: { 0: stats(10, 0) }, new: {} } });
  assert.equal(judgeClaims(p, r)[0]!.verdict, "inconclusive");
});

test("safety: a violation wins over an inconclusive condition -> refuted", () => {
  const p = plan([safety([{ invariantHolds: "inv" }, { migrationSucceeded: "m/01.sql" }])]);
  const r = result(p, {
    steps: p.steps.map((step, index) => ({ index, step, ok: index !== 1, ms: 1, error: index === 1 ? "55P03 lock timeout" : undefined })),
    invariants: [{ name: "inv", ok: false, error: true, detail: "invariant query failed" }],
  });
  assert.equal(judgeClaims(p, r)[0]!.verdict, "refuted");
});

test("safety: allClean holds only with queries, no errors and good invariants", () => {
  const p = plan([safety([{ allClean: true }])]);
  assert.equal(judgeClaims(p, result(p))[0]!.verdict, "held");
  const idle = result(p, { traffic: { old: { 0: stats(0, 0) }, new: {} } });
  assert.equal(judgeClaims(p, idle)[0]!.verdict, "inconclusive");
  const noisy = result(p, { traffic: { old: { 0: stats(9, 1, { "q: 57014 timeout": 1 }) }, new: {} } });
  assert.equal(judgeClaims(p, noisy)[0]!.verdict, "refuted");
});

test("a rehearsal that stopped early leaves every claim inconclusive", () => {
  const p = plan([safety([{ allClean: true }]), hazard([{ invariantFailed: "inv" }])]);
  const r = result(p, { error: "08006 connection lost", invariants: [{ name: "inv", ok: false, detail: "bad" }] });
  assert.deepEqual(judgeClaims(p, r).map((c) => c.verdict), ["inconclusive", "inconclusive"]);
});

test("validation: a claim naming a missing invariant, migration or step is a plan error", () => {
  const cases: Claim[] = [
    hazard([{ invariantFailed: "typo" }]),
    hazard([{ migrationFailed: "m/02.sql" }]),
    hazard([{ queryErrors: { version: "old", afterStep: "nope" } }]),
    hazard([{ queryErrors: { version: "new", afterStep: 1 } }]),
    safety([{ invariantHolds: "typo" }]),
    { id: "x", kind: "safety", source: "s", statement: "x", expect: [{ invariantFailed: "inv" }] } as unknown as Claim,
    { id: "x", kind: "hazard", source: "s", statement: "x", expect: [] },
  ];
  for (const c of cases) assert.throws(() => validatePlan(plan([c])), PlanError, JSON.stringify(c));
  validatePlan(plan([hazard([{ invariantFailed: "inv" }, { queryErrors: { version: "old", afterStep: "mig" } }])]));
});

test("validation: a hold needs sql and a positive duration", () => {
  const p = plan([]);
  p.steps.splice(1, 0, { hold: { sql: "SELECT 1", ms: 0 } });
  assert.throws(() => validatePlan(p), PlanError);
  p.steps[1] = { hold: { sql: "SELECT 1", ms: 100 } };
  validatePlan(p);
});

test("hazard: connection-level samples are not query errors", () => {
  const p = plan([hazard([{ queryErrors: { version: "old", afterStep: 1 } }])]);
  const r = result(p, { traffic: { old: { 0: stats(5, 0), 1: stats(5, 0, { "connection: terminating connection": 1 }) }, new: {} } });
  assert.equal(judgeClaims(p, r)[0]!.verdict, "not-reproduced");
});

test("validation: unknown keys and wrong types are plan errors, not defaults", () => {
  const bad: ((p: Plan) => void)[] = [
    (p) => Object.assign(p.steps[1]!, { lockTimeoutMS: 100 }),
    (p) => p.steps.splice(1, 0, { hold: { sql: "SELECT 1", ms: 10, mode: "x" } } as never),
    (p) => Object.assign(p.traffic, { worker: 10 }),
    (p) => Object.assign(p.traffic, { statementTimeoutMs: "500; DROP TABLE x" }),
    (p) => Object.assign(p, { claims: { a: 1 } }),
    (p) => Object.assign(p, { seed: ["a.sql"] }),
    (p) => Object.assign(p, { name: "../escape" }),
    (p) => Object.assign(p.invariants[0]!, { sqll: "x" }),
  ];
  for (const f of bad) {
    const p = plan([]);
    f(p);
    assert.throws(() => validatePlan(p), PlanError, f.toString());
  }
});

test("a statement that cannot run in a transaction stops the rehearsal; other failures do not", () => {
  const step = (over: Partial<StepResult>): StepResult => ({ index: 1, step: { migrate: "m/01.sql" }, ok: false, ms: 1, ...over });
  const cic = step({ code: "25001", error: "25001 CREATE INDEX CONCURRENTLY cannot run inside a transaction block" });
  assert.match(transactionLimit(cic)!, /step 1 .*m\/01\.sql.*limit of Probato, not a finding.*CREATE INDEX CONCURRENTLY/);
  assert.ok(transactionLimit(step({ code: "2D000", error: "2D000 invalid transaction termination" })));
  assert.ok(transactionLimit({ ...cic, step: { hold: { sql: "VACUUM", ms: 1 } } }));
  // A lock timeout or a failed constraint is evidence about the change.
  for (const code of ["55P03", "23514", undefined]) assert.equal(transactionLimit(step({ code, error: "x" })), undefined);
  // Backfill batches are not wrapped in a transaction, so there the failure is real.
  assert.equal(transactionLimit({ ...cic, step: { backfill: { sql: "b.sql", boundSql: "x", batchSize: 1 } } }), undefined);
  assert.equal(transactionLimit(step({ ok: true })), undefined);
});

test("the server address and the report show host and port, never credentials", () => {
  assert.equal(serverAddress(DEFAULT_DATABASE_URL), "localhost:55432");
  const server = serverAddress("postgres://alice:s3cret@db.example:6543/app");
  assert.equal(server, "db.example:6543");
  assert.equal(serverAddress("postgres://u:p@[::1]:5433/x"), "[::1]:5433");
  const p = plan([]);
  assert.match(markdownReport(p, result(p, { server })), /\(database `x` on `db\.example:6543`\)/);
});
