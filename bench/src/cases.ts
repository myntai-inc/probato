import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const BENCH_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CASES_DIR = process.env.PROBATO_CASES_DIR ?? join(BENCH_DIR, "cases");
// Another cases folder gets its own output folder, so the main bench's results are never overwritten.
export const OUT_DIR = process.env.PROBATO_CASES_DIR
  ? join(BENCH_DIR, "out", "extra", process.env.PROBATO_CASES_DIR.replace(/[^A-Za-z0-9]+/g, "_").slice(-60))
  : join(BENCH_DIR, "out");

export type Step =
  | { traffic: "old" | "new"; action: "start" | "stop"; note?: string }
  | { sleep: number }
  /** Evaluate the named invariant at this point instead of at the end. */
  | { check: string }
  | { migrate: string }
  | {
      backfill: {
        sql: string;
        boundSql: string;
        batchSize: number;
        crashAfterBatch?: number;
      };
    };

export type Expectation =
  | { migrationFailed: string }
  | { invariantFailed: string }
  | { queryErrors: { version: "old" | "new"; afterStep: number; codes?: string[] } };

export interface CaseSpec {
  id: string;
  dir: string;
  title: string;
  scenario: number | null;
  origin: string;
  lintClean: boolean;
  story: string;
  mechanism: string;
  relevantRules: { squawk: string[]; pgfence: string[] };
  steps: Step[];
  invariants: { name: string; sql: string }[];
  expectBroken: Expectation[];
  relevantRulesNote?: string;
  /** A fixed variant: the rehearsal should pass (no failed step, no app error, invariants hold). */
  expectClean?: boolean;
  variantOf?: string;
  /** For a fixed variant: what differs from the paired case. */
  variantChange?: string;
  control?: { description: string; dropCrash: boolean };
}

export function loadCases(filter?: string): CaseSpec[] {
  return readdirSync(CASES_DIR)
    .filter((d) => existsSync(join(CASES_DIR, d, "case.json")))
    .filter((d) => !filter || d.startsWith(filter))
    .sort()
    .map((id) => {
      const dir = join(CASES_DIR, id);
      const spec = JSON.parse(readFileSync(join(dir, "case.json"), "utf8"));
      return { id, dir, ...spec } as CaseSpec;
    });
}

/** Migration files of a case, in the order the steps apply them. */
export function migrationFiles(c: CaseSpec): string[] {
  return c.steps.flatMap((s) => ("migrate" in s ? [s.migrate] : []));
}

export function readCaseFile(c: CaseSpec, rel: string): string {
  return readFileSync(join(c.dir, rel), "utf8");
}
