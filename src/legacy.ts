/**
 * Read a bench case (case.json, the M0 format) as a plan.
 *
 * Claims are derived from the case's expectations:
 * - `expectBroken` becomes one hazard claim whose expected failures are those entries.
 * - `expectClean` becomes one safety claim (`allClean`).
 * - A fixed variant (`variantOf`) also carries its paired case's hazard claim, when
 *   every reference in it exists in the variant; the rehearsal should then report
 *   it as not reproduced.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DEFAULT_TRAFFIC } from "./traffic.ts";
import { PlanError, validatePlan, type Claim, type FailureExpectation, type Plan, type Step } from "./plan.ts";

interface CaseJson {
  title: string;
  mechanism?: string;
  steps: Step[];
  invariants: Plan["invariants"];
  expectBroken?: FailureExpectation[];
  expectClean?: boolean;
  variantOf?: string;
}

const SOURCE = "bench author (expected outcome in case.json)";

function readCase(file: string): CaseJson {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as CaseJson;
  } catch (e) {
    throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
  }
}

function hazardFrom(c: CaseJson, id: string, source: string): Claim | undefined {
  if (!c.expectBroken?.length) return undefined;
  return {
    id,
    kind: "hazard",
    source,
    statement: c.mechanism ? `This procedure breaks: ${c.mechanism}.` : "This procedure breaks.",
    expect: c.expectBroken,
  };
}

/** Load a case.json (or a directory holding one) as a validated plan. */
export function loadCasePlan(fileOrDir: string): Plan {
  const file = resolve(fileOrDir.endsWith(".json") ? fileOrDir : join(fileOrDir, "case.json"));
  if (!existsSync(file)) throw new PlanError(`${fileOrDir}: no case.json found`);
  const dir = dirname(file);
  const c = readCase(file);
  const exists = (f: string) => existsSync(join(dir, f));
  const claims: Claim[] = [];
  const hazard = hazardFrom(c, "hazard", SOURCE);
  if (hazard) claims.push(hazard);
  if (c.expectClean) {
    claims.push({
      id: "safety",
      kind: "safety",
      source: SOURCE,
      statement: "This procedure is safe: every step succeeds, every invariant holds, and neither app version gets a query error.",
      expect: [{ allClean: true }],
    });
  }
  const plan: Plan = {
    name: basename(dir),
    title: c.title,
    dir,
    schema: "schema.sql",
    seed: exists("seed.sql") ? "seed.sql" : undefined,
    queries: {
      ...(exists("queries.old.sql") ? { old: "queries.old.sql" } : {}),
      ...(exists("queries.new.sql") ? { new: "queries.new.sql" } : {}),
    },
    traffic: { ...DEFAULT_TRAFFIC },
    steps: c.steps,
    invariants: c.invariants ?? [],
    claims,
    notReproduced: [],
  };
  validatePlan(plan);

  if (c.variantOf) {
    const pairedFile = join(dir, "..", c.variantOf, "case.json");
    const paired = existsSync(pairedFile) ? hazardFrom(readCase(pairedFile), `hazard-from-${c.variantOf}`, `bench author (expected outcome of ${c.variantOf})`) : undefined;
    // A numeric afterStep indexes the paired case's steps, which need not line up with the
    // variant's (01f adds a step), so such a hazard cannot be carried over.
    const numericStep = paired?.kind === "hazard" && paired.expect.some((e) => "queryErrors" in e && typeof e.queryErrors.afterStep === "number");
    if (paired && !numericStep) {
      const withPaired = { ...plan, claims: [...claims, paired] };
      try {
        validatePlan(withPaired);
        return withPaired;
      } catch {
        // The paired hazard names a migration or invariant this variant does not have
        // (03f drops the down migration); it cannot be checked here, so leave it out.
      }
    }
  }
  return plan;
}
