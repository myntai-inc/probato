/**
 * A rehearsal plan: the database before the migration, the two application
 * versions' queries, the release steps, invariants, and the claims to verify.
 *
 * Plans are written in YAML (plan.yaml). File paths inside a plan are relative
 * to the plan file's directory.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { DEFAULT_TRAFFIC, type TrafficOptions } from "./traffic.ts";

export type Version = "old" | "new";

/** A step may carry a name, so that claims can refer to it instead of its index. */
interface Named {
  name?: string;
}

export type Step = Named &
  (
    | { traffic: Version; action: "start" | "stop"; note?: string }
    | { sleep: number }
    /** Evaluate the named invariant at this point instead of at the end. */
    | { check: string }
    | {
        migrate: string;
        /** SET lock_timeout for the migration's transaction (ms). Unset means wait indefinitely, as Postgres does by default. */
        lockTimeoutMs?: number;
        /** SET statement_timeout for the migration's transaction (ms). Unset means none. */
        statementTimeoutMs?: number;
        /** Retry the whole file this many times when it fails with lock_timeout (55P03). */
        retries?: number;
        retryDelayMs?: number;
      }
    | {
        backfill: {
          sql: string;
          boundSql: string;
          batchSize: number;
          crashAfterBatch?: number;
        };
      }
    | {
        /**
         * Open a transaction, run `sql` inside it (taking whatever locks it takes),
         * and keep the transaction open for `ms` before committing. The step returns
         * as soon as `sql` has run, so later steps run while the locks are held:
         * a long report query, a stuck worker, or an idle-in-transaction session.
         */
        hold: { sql: string; ms: number };
      }
  );

/** Observations that make a hazard claim reproduced. All listed ones must be observed. */
export type FailureExpectation =
  | { migrationFailed: string }
  | { invariantFailed: string }
  | { queryErrors: { version: Version; afterStep: number | string; codes?: string[] } };

/** Conditions that make a safety claim hold. All listed ones must hold. */
export type SafetyCondition =
  | { migrationSucceeded: string }
  | { invariantHolds: string }
  | { noQueryErrors: { version: Version; afterStep?: number | string } }
  /** Every step succeeds, every invariant holds, and neither app version gets a query error. */
  | { allClean: true };

export type Claim =
  | { id: string; kind: "hazard"; source: string; statement: string; expect: FailureExpectation[] }
  | { id: string; kind: "safety"; source: string; statement: string; expect: SafetyCondition[] };

export interface Invariant {
  name: string;
  /** Must return one row with a boolean `ok` and a text `detail`. */
  sql: string;
}

export interface Plan {
  /** Short identifier, used for the database name and report file names. */
  name: string;
  title: string;
  /** Directory that file paths in the plan are relative to. */
  dir: string;
  schema: string;
  seed?: string;
  queries: Partial<Record<Version, string>>;
  traffic: TrafficOptions;
  steps: Step[];
  invariants: Invariant[];
  claims: Claim[];
  /** Plan-specific conditions this rehearsal does not reproduce, added to the default list. */
  notReproduced: string[];
}

export class PlanError extends Error {}

/** Plan names become part of a database name and of report file names. */
const PLAN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

const STEP_KEYS: Record<string, string[]> = {
  traffic: ["traffic", "action", "note"],
  sleep: ["sleep"],
  check: ["check"],
  migrate: ["migrate", "lockTimeoutMs", "statementTimeoutMs", "retries", "retryDelayMs"],
  backfill: ["backfill"],
  hold: ["hold"],
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isNonNegInt = (x: unknown) => Number.isInteger(x) && (x as number) >= 0;

export function readPlanFile(p: Plan, rel: string): string {
  return readFileSync(join(p.dir, rel), "utf8");
}

/** Resolve a step reference (index or step name) to an index. */
export function stepIndex(p: Plan, ref: number | string): number {
  if (typeof ref === "number") return ref;
  const i = p.steps.findIndex((s) => s.name === ref);
  if (i < 0) throw new PlanError(`no step named "${ref}"`);
  return i;
}

export function describeStep(s: Step): string {
  const label = s.name ? `${s.name}: ` : "";
  if ("sleep" in s) return `${label}sleep ${s.sleep}ms`;
  if ("check" in s) return `${label}check "${s.check}"`;
  if ("traffic" in s) return `${label}${s.action} ${s.traffic} app${s.note ? ` (${s.note})` : ""}`;
  if ("migrate" in s) {
    const opts = [
      s.lockTimeoutMs !== undefined ? `lock_timeout=${s.lockTimeoutMs}ms` : "",
      s.statementTimeoutMs !== undefined ? `statement_timeout=${s.statementTimeoutMs}ms` : "",
      s.retries ? `${s.retries} retries` : "",
    ].filter(Boolean);
    return `${label}migrate ${s.migrate}${opts.length ? ` (${opts.join(", ")})` : ""}`;
  }
  if ("hold" in s) return `${label}hold a transaction for ${s.hold.ms}ms: ${s.hold.sql.replace(/\s+/g, " ").trim()}`;
  return `${label}backfill ${s.backfill.sql}${s.backfill.crashAfterBatch ? ` (crash after batch ${s.backfill.crashAfterBatch})` : ""}`;
}

/**
 * Check a plan's shape and its references. Throws PlanError listing every problem.
 * A claim that names a missing invariant, migration or step is an error, not a
 * claim that "did not reproduce": a typo must never read as a verdict.
 */
export function validatePlan(p: Plan): void {
  const errs: string[] = [];
  const fileExists = (rel: unknown, what: string) => {
    if (typeof rel !== "string") errs.push(`${what}: must be a file path`);
    else if (!existsSync(join(p.dir, rel))) errs.push(`${what}: file not found: ${rel}`);
  };
  /** Unknown keys are errors: a misspelt option must not silently rehearse a different procedure. */
  const onlyKeys = (o: Record<string, unknown>, allowed: string[], what: string) => {
    const extra = Object.keys(o).filter((k) => !allowed.includes(k));
    if (extra.length) errs.push(`${what}: unknown key(s) ${extra.join(", ")} (allowed: ${allowed.join(", ")})`);
  };
  if (!PLAN_NAME.test(p.name)) errs.push(`name "${p.name}" must match ${PLAN_NAME} (it names the database and the report files)`);
  fileExists(p.schema, "schema");
  if (p.seed !== undefined) fileExists(p.seed, "seed");
  if (!isObj(p.queries)) errs.push("queries must be a mapping with old and/or new");
  else {
    onlyKeys(p.queries, ["old", "new"], "queries");
    for (const [v, f] of Object.entries(p.queries)) fileExists(f, `queries.${v}`);
  }
  if (!isObj(p.traffic)) errs.push("traffic must be a mapping");
  else {
    onlyKeys(p.traffic, Object.keys(DEFAULT_TRAFFIC), "traffic");
    for (const [k, v] of Object.entries(p.traffic)) if (!isNonNegInt(v)) errs.push(`traffic.${k} must be a non-negative integer`);
    if (!(p.traffic.workers >= 1)) errs.push("traffic.workers must be at least 1");
  }
  for (const k of ["steps", "invariants", "claims", "notReproduced"] as const) {
    if (!Array.isArray(p[k])) errs.push(`${k} must be a list`);
  }
  if (errs.length) throw new PlanError(`invalid plan ${p.name}:\n  ${errs.join("\n  ")}`);

  const invNames = new Set<string>();
  for (const [i, inv] of p.invariants.entries()) {
    if (!isObj(inv) || typeof inv.name !== "string" || typeof inv.sql !== "string") {
      errs.push(`invariants[${i}]: needs name and sql`);
      continue;
    }
    onlyKeys(inv, ["name", "sql"], `invariants[${i}]`);
    if (invNames.has(inv.name)) errs.push(`invariants[${i}]: duplicate name "${inv.name}"`);
    invNames.add(inv.name);
  }

  const stepNames = new Set<string>();
  const migrated = new Set<string>();
  for (const [i, raw] of p.steps.entries()) {
    const at = `steps[${i}]`;
    // Plans come from YAML, so check every field's type before trusting the Step type.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s: any = raw;
    if (!isObj(raw)) {
      errs.push(`${at}: not an object`);
      continue;
    }
    if (s.name !== undefined) {
      if (typeof s.name !== "string") errs.push(`${at}: name must be a string`);
      else if (stepNames.has(s.name)) errs.push(`${at}: duplicate step name "${s.name}"`);
      else stepNames.add(s.name);
    }
    const kinds = ["traffic", "sleep", "check", "migrate", "backfill", "hold"].filter((k) => k in s);
    if (kinds.length !== 1) {
      errs.push(`${at}: needs exactly one of traffic, sleep, check, migrate, backfill, hold (got ${kinds.join(", ") || "none"})`);
      continue;
    }
    onlyKeys(s, ["name", ...STEP_KEYS[kinds[0]!]!], at);
    if ("traffic" in s) {
      if (s.traffic !== "old" && s.traffic !== "new") errs.push(`${at}: traffic must be old or new`);
      else if (!p.queries[s.traffic as Version]) errs.push(`${at}: traffic ${s.traffic} needs queries.${s.traffic}`);
      if (s.action !== "start" && s.action !== "stop") errs.push(`${at}: action must be start or stop`);
    } else if ("sleep" in s) {
      if (!isNonNegInt(s.sleep)) errs.push(`${at}: sleep must be a non-negative integer (ms)`);
    } else if ("check" in s) {
      if (!invNames.has(s.check)) errs.push(`${at}: no invariant named "${s.check}"`);
    } else if ("migrate" in s) {
      if (typeof s.migrate !== "string") errs.push(`${at}: migrate must be a file path`);
      else {
        fileExists(s.migrate, at);
        migrated.add(s.migrate);
      }
      for (const k of ["lockTimeoutMs", "statementTimeoutMs", "retries", "retryDelayMs"] as const) {
        if (s[k] !== undefined && !isNonNegInt(s[k])) errs.push(`${at}: ${k} must be a non-negative integer`);
      }
    } else if ("backfill" in s) {
      const b: any = s.backfill;
      if (!isObj(s.backfill) || typeof b.sql !== "string" || typeof b.boundSql !== "string" || !(Number.isInteger(b.batchSize) && b.batchSize > 0)) {
        errs.push(`${at}: backfill needs sql, boundSql and a positive batchSize`);
      } else {
        onlyKeys(b, ["sql", "boundSql", "batchSize", "crashAfterBatch"], `${at}.backfill`);
        fileExists(b.sql, at);
        if (b.crashAfterBatch !== undefined && !(Number.isInteger(b.crashAfterBatch) && b.crashAfterBatch >= 1)) {
          errs.push(`${at}: crashAfterBatch must be an integer >= 1`);
        }
      }
    } else if ("hold" in s) {
      const h: any = s.hold;
      if (!isObj(s.hold) || typeof h.sql !== "string" || !(Number.isInteger(h.ms) && (h.ms as number) > 0)) {
        errs.push(`${at}: hold needs sql and a positive ms`);
      } else onlyKeys(h, ["sql", "ms"], `${at}.hold`);
    }
  }

  const stepRef = (ref: unknown, at: string) => {
    if (typeof ref === "number") {
      if (!(Number.isInteger(ref) && ref >= 0 && ref < p.steps.length)) errs.push(`${at}: afterStep ${ref} is out of range`);
    } else if (typeof ref === "string") {
      if (!stepNames.has(ref)) errs.push(`${at}: no step named "${ref}"`);
    } else errs.push(`${at}: afterStep must be a step index or name`);
  };
  const versionTraffic = (v: unknown, at: string) => {
    if (v !== "old" && v !== "new") errs.push(`${at}: version must be old or new`);
    else if (!p.steps.some((s) => "traffic" in s && s.traffic === v && s.action === "start")) errs.push(`${at}: the plan never starts ${v} traffic`);
  };

  const ids = new Set<string>();
  for (const [i, c] of p.claims.entries()) {
    const at = `claims[${i}]`;
    if (!isObj(c)) {
      errs.push(`${at}: not an object`);
      continue;
    }
    onlyKeys(c, ["id", "kind", "source", "statement", "expect"], at);
    for (const k of ["id", "source", "statement"] as const) if (typeof c[k] !== "string" || !c[k]) errs.push(`${at}: needs ${k}`);
    if (typeof c.id === "string") {
      if (ids.has(c.id)) errs.push(`${at}: duplicate id "${c.id}"`);
      ids.add(c.id);
    }
    if (c.kind !== "hazard" && c.kind !== "safety") errs.push(`${at}: kind must be hazard or safety`);
    if (!Array.isArray(c.expect) || c.expect.length === 0) {
      errs.push(`${at}: expect must list at least one ${c.kind === "safety" ? "condition" : "expected failure"}`);
      continue;
    }
    for (const [j, e] of (c.expect as unknown[]).entries()) {
      const eat = `${at}.expect[${j}]`;
      if (!isObj(e) || Object.keys(e).length !== 1) {
        errs.push(`${eat}: needs exactly one key`);
        continue;
      }
      const key = Object.keys(e)[0]!;
      const allowed = c.kind === "hazard" ? ["migrationFailed", "invariantFailed", "queryErrors"] : ["migrationSucceeded", "invariantHolds", "noQueryErrors", "allClean"];
      if (!allowed.includes(key)) {
        errs.push(`${eat}: ${key} is not valid for a ${c.kind} claim (use ${allowed.join(", ")})`);
        continue;
      }
      const val = e[key];
      if (key === "migrationFailed" || key === "migrationSucceeded") {
        if (typeof val !== "string" || !migrated.has(val)) errs.push(`${eat}: no migrate step runs "${String(val)}"`);
      } else if (key === "invariantFailed" || key === "invariantHolds") {
        if (typeof val !== "string" || !invNames.has(val)) errs.push(`${eat}: no invariant named "${String(val)}"`);
      } else if (key === "queryErrors") {
        if (!isObj(val)) errs.push(`${eat}: queryErrors needs version and afterStep`);
        else {
          onlyKeys(val, ["version", "afterStep", "codes"], eat);
          versionTraffic(val.version, eat);
          stepRef(val.afterStep, eat);
          if (val.codes !== undefined && !(Array.isArray(val.codes) && val.codes.every((x) => typeof x === "string"))) {
            errs.push(`${eat}: codes must be a list of SQLSTATE strings`);
          }
        }
      } else if (key === "noQueryErrors") {
        if (!isObj(val)) errs.push(`${eat}: noQueryErrors needs version`);
        else {
          onlyKeys(val, ["version", "afterStep"], eat);
          versionTraffic(val.version, eat);
          if (val.afterStep !== undefined) stepRef(val.afterStep, eat);
        }
      } else if (key === "allClean" && val !== true) errs.push(`${eat}: allClean must be true`);
    }
  }
  for (const [i, n] of p.notReproduced.entries()) if (typeof n !== "string") errs.push(`notReproduced[${i}]: must be a string`);
  if (errs.length) throw new PlanError(`invalid plan ${p.name}:\n  ${errs.join("\n  ")}`);
}

/** Load and validate a plan.yaml. */
export function loadPlan(file: string): Plan {
  const path = resolve(file);
  let doc: unknown;
  try {
    doc = parseYaml(readFileSync(path, "utf8"));
  } catch (e) {
    throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
  }
  if (!isObj(doc)) throw new PlanError(`${file}: the plan must be a YAML mapping`);
  const known = ["name", "title", "schema", "seed", "queries", "traffic", "steps", "invariants", "claims", "notReproduced"];
  const unknown = Object.keys(doc).filter((k) => !known.includes(k));
  if (unknown.length) throw new PlanError(`${file}: unknown top-level keys: ${unknown.join(", ")}`);
  if (typeof doc.schema !== "string") throw new PlanError(`${file}: schema (a SQL file path) is required`);
  for (const k of ["name", "title"] as const) {
    if (doc[k] !== undefined && typeof doc[k] !== "string") throw new PlanError(`${file}: ${k} must be a string`);
  }
  if (doc.traffic !== undefined && !isObj(doc.traffic)) throw new PlanError(`${file}: traffic must be a mapping`);
  const dir = dirname(path);
  const fallbackName = basename(path).replace(/\.ya?ml$/, "") === "plan" ? basename(dir) : basename(path).replace(/\.ya?ml$/, "");
  // Present-but-wrong-typed fields are passed through as they are, so validatePlan rejects them
  // instead of a default silently taking their place.
  const plan: Plan = {
    name: (doc.name as string | undefined) ?? fallbackName,
    title: (doc.title as string | undefined) ?? fallbackName,
    dir,
    schema: doc.schema,
    seed: doc.seed as string | undefined,
    queries: (doc.queries ?? {}) as Plan["queries"],
    traffic: { ...DEFAULT_TRAFFIC, ...((doc.traffic ?? {}) as Partial<TrafficOptions>) },
    steps: doc.steps as Step[],
    invariants: (doc.invariants ?? []) as Invariant[],
    claims: (doc.claims ?? []) as Claim[],
    notReproduced: (doc.notReproduced ?? []) as string[],
  };
  validatePlan(plan);
  return plan;
}
