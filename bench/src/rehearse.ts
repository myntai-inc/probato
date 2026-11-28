/**
 * Rehearse every bench case against a real Postgres:
 * schema + seed, then the case's steps (old/new app traffic, migrations,
 * batched backfill with an optional crash), then invariants.
 *
 * Usage: node bench/src/rehearse.ts [case-prefix]
 * Env:   DATABASE_URL (default postgres://postgres:probato@localhost:55432/postgres)
 */
import pg from "pg";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadCases, readCaseFile, OUT_DIR, type CaseSpec, type Step } from "./cases.ts";
import { parseQueries } from "./queries.ts";
import { AppTraffic, type PhaseStats } from "./traffic.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:probato@localhost:55432/postgres";

export interface StepResult {
  index: number;
  step: Step;
  ok: boolean;
  ms: number;
  error?: string;
  detail?: string;
}

export interface CaseResult {
  id: string;
  title: string;
  steps: StepResult[];
  traffic: Record<"old" | "new", Record<number, PhaseStats>>;
  invariants: { name: string; ok: boolean; detail: string; error?: boolean }[];
  expectations: { expectation: unknown; observed: boolean }[];
  broken: boolean;
  /** For expectClean variants: every step ok, no app query error, every invariant holds. */
  clean: boolean;
  expectClean: boolean;
  postgres: string;
  finishedAt: string;
  error?: string;
  control?: { description: string; invariants: CaseResult["invariants"] };
}

/** A connected client whose 'error' events (backend terminated) do not crash the process. */
export async function connect(connectionString: string, application_name?: string): Promise<pg.Client> {
  const c = new pg.Client({ connectionString, application_name });
  c.on("error", (e) => console.error(`  [${application_name ?? "client"}] connection error: ${e.message}`));
  await c.connect();
  return c;
}

async function withClient<T>(url: string, name: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = await connect(url, name);
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

function dbUrl(name: string): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${name}`;
  return u.toString();
}

function errText(e: unknown): string {
  const err = e as { code?: string; message: string; detail?: string };
  return `${err.code ?? "?"} ${err.message}${err.detail ? ` (${err.detail})` : ""}`;
}

async function runFileInTransaction(url: string, sql: string): Promise<void> {
  await withClient(url, "migrate", async (c) => {
    try {
      await c.query("BEGIN");
      await c.query(sql);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    }
  });
}

/**
 * Batched backfill job. Each batch commits on its own, then the job saves its
 * checkpoint in a separate statement. With crashAfterBatch = k the worker dies
 * after batch k commits and before the checkpoint is saved; a new worker
 * resumes from the last saved checkpoint.
 */
async function runBackfill(
  c: CaseSpec,
  url: string,
  b: Extract<Step, { backfill: unknown }>["backfill"],
): Promise<string> {
  const batchSql = readCaseFile(c, b.sql);
  if (b.crashAfterBatch !== undefined && !(Number.isInteger(b.crashAfterBatch) && b.crashAfterBatch >= 1)) {
    throw new Error(`crashAfterBatch must be an integer >= 1, got ${b.crashAfterBatch}`);
  }
  const log: string[] = [];
  const bound = await withClient(url, "backfill", async (setup) => {
    await setup.query(
      "CREATE TABLE IF NOT EXISTS probato_job_state (job text PRIMARY KEY, last_id bigint NOT NULL, bound bigint NOT NULL)",
    );
    const bound = Number((await setup.query(b.boundSql)).rows[0].bound);
    await setup.query(
      "INSERT INTO probato_job_state (job, last_id, bound) VALUES ('backfill', 0, $1) ON CONFLICT (job) DO UPDATE SET last_id = 0, bound = $1",
      [bound],
    );
    return bound;
  });
  log.push(`bound=${bound}`);

  let batchNo = 0;
  let crashed = false;
  for (;;) {
    // One worker process: runs batches until done, or dies after the configured batch.
    const died = await withClient(url, "backfill", async (w) => {
      const st = (await w.query("SELECT last_id FROM probato_job_state WHERE job = 'backfill'")).rows[0];
      let last = Number(st.last_id);
      if (crashed) log.push(`resumed from checkpoint last_id=${last}`);
      while (last < bound) {
        const to = Math.min(last + b.batchSize, bound);
        const r = await w.query(batchSql, [last, to]);
        batchNo++;
        if (!crashed && b.crashAfterBatch === batchNo) {
          crashed = true;
          log.push(`batch ${batchNo} (${last},${to}] committed (${r.rowCount} rows); worker killed before checkpoint`);
          return true;
        }
        await w.query("UPDATE probato_job_state SET last_id = $1 WHERE job = 'backfill'", [to]);
        last = to;
      }
      return false;
    });
    if (!died) break;
  }
  if (b.crashAfterBatch !== undefined && !crashed) {
    throw new Error(`crashAfterBatch=${b.crashAfterBatch} never fired: only ${batchNo} batches ran`);
  }
  log.push(`${batchNo} batches executed`);
  return log.join("; ");
}

async function evalInvariant(url: string, inv: { name: string; sql: string }): Promise<CaseResult["invariants"][number]> {
  return withClient(url, "check", async (check) => {
    try {
      const row = (await check.query(inv.sql)).rows[0];
      return { name: inv.name, ok: Boolean(row.ok), detail: String(row.detail ?? "") };
    } catch (e) {
      return { name: inv.name, ok: false, error: true, detail: `invariant query failed: ${errText(e)}` };
    }
  });
}

async function rehearse(c: CaseSpec, suffix = ""): Promise<CaseResult> {
  const dbName = `probato_${c.id.replace(/[^a-z0-9]/gi, "_").toLowerCase()}${suffix}`;
  const postgres = await withClient(ADMIN_URL, "admin", async (admin) => {
    const v = (await admin.query("SHOW server_version")).rows[0].server_version as string;
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    return v;
  });
  const url = dbUrl(dbName);

  await withClient(url, "setup", async (setup) => {
    await setup.query(readCaseFile(c, "schema.sql"));
    await setup.query(readCaseFile(c, "seed.sql"));
  });

  let phase = -1;
  const apps = {
    old: new AppTraffic("old", url, parseQueries(readCaseFile(c, "queries.old.sql")), () => phase),
    new: new AppTraffic("new", url, parseQueries(readCaseFile(c, "queries.new.sql")), () => phase),
  };
  const started = { old: false, new: false };
  const steps: StepResult[] = [];
  const checked: CaseResult["invariants"] = [];

  for (const [index, step] of c.steps.entries()) {
    phase = index;
    const t0 = performance.now();
    const res: StepResult = { index, step, ok: true, ms: 0 };
    try {
      if ("sleep" in step) {
        await new Promise((r) => setTimeout(r, step.sleep));
      } else if ("traffic" in step) {
        if (step.action === "start") {
          await apps[step.traffic].start();
          started[step.traffic] = true;
        } else {
          await apps[step.traffic].stop();
          started[step.traffic] = false;
        }
      } else if ("migrate" in step) {
        await runFileInTransaction(url, readCaseFile(c, step.migrate));
      } else if ("backfill" in step) {
        res.detail = await runBackfill(c, url, step.backfill);
      } else if ("check" in step) {
        const inv = c.invariants.find((i) => i.name === step.check);
        if (!inv) throw new Error(`no invariant named "${step.check}"`);
        const r = await evalInvariant(url, inv);
        checked.push({ ...r, detail: `${r.detail} (checked at step ${index})` });
        res.detail = `${r.ok ? "holds" : "VIOLATED"}: ${r.detail}`;
      }
    } catch (e) {
      res.ok = false;
      res.error = errText(e);
    }
    res.ms = Math.round(performance.now() - t0);
    steps.push(res);
  }
  for (const v of ["old", "new"] as const) if (started[v]) await apps[v].stop();

  const checkedNames = new Set(c.steps.flatMap((s) => ("check" in s ? [s.check] : [])));
  const invariants: CaseResult["invariants"] = [...checked];
  for (const inv of c.invariants) if (!checkedNames.has(inv.name)) invariants.push(await evalInvariant(url, inv));

  const traffic = {
    old: Object.fromEntries(apps.old.stats),
    new: Object.fromEntries(apps.new.stats),
  };
  const expectations = c.expectBroken.map((e) => {
    let observed = false;
    if ("migrationFailed" in e) {
      observed = steps.some((s) => "migrate" in s.step && s.step.migrate === e.migrationFailed && !s.ok);
    } else if ("invariantFailed" in e) {
      // A query that could not run says nothing about the data, so it never counts as the expected failure.
      observed = invariants.some((i) => i.name === e.invariantFailed && !i.ok && !i.error);
    } else {
      // Errors must appear only after the step: a noisy baseline means the queries themselves are broken.
      const { version, afterStep, codes } = e.queryErrors;
      const stats = [...apps[version].stats];
      const baselineClean = stats.every(([p, s]) => p >= afterStep || s.errors === 0);
      const matching = (s: PhaseStats) =>
        codes ? Object.keys(s.errorSamples).some((k) => codes.some((code) => k.includes(`: ${code} `))) : s.errors > 0;
      observed = baselineClean && stats.some(([p, s]) => p >= afterStep && matching(s));
    }
    return { expectation: e, observed };
  });
  return {
    id: c.id,
    title: c.title,
    steps,
    traffic,
    invariants,
    expectations,
    broken: expectations.length > 0 && expectations.every((x) => x.observed) && !invariants.some((i) => i.error),
    clean:
      steps.every((s) => s.ok) &&
      invariants.every((i) => i.ok) &&
      (["old", "new"] as const).every((v) => [...apps[v].stats.values()].every((s) => s.errors === 0)),
    expectClean: Boolean(c.expectClean),
    postgres,
    finishedAt: new Date().toISOString(),
  };
}

function describeStep(s: Step): string {
  if ("sleep" in s) return `sleep ${s.sleep}ms`;
  if ("check" in s) return `check "${s.check}"`;
  if ("traffic" in s) return `${s.action} ${s.traffic} app${s.note ? ` (${s.note})` : ""}`;
  if ("migrate" in s) return `migrate ${s.migrate}`;
  return `backfill ${s.backfill.sql}${s.backfill.crashAfterBatch ? ` (crash after batch ${s.backfill.crashAfterBatch})` : ""}`;
}

export const asExpected = (r: CaseResult) => (r.expectClean ? r.clean : r.broken);

export function outcome(r: CaseResult): string {
  if (r.expectClean) return r.clean ? "PASSED (fixed variant, as expected)" : "DID NOT PASS (fixed variant expected to pass)";
  return r.broken ? "BROKEN (all expected failures observed)" : "NOT BROKEN as expected";
}

export function printResult(r: CaseResult): void {
  console.log(`\n=== ${r.id}: ${r.title}`);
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
  for (const i of r.invariants) console.log(`  invariant "${i.name}": ${i.ok ? "holds" : "VIOLATED"} - ${i.detail}`);
  for (const i of r.control?.invariants ?? []) console.log(`  control (${r.control!.description}): "${i.name}": ${i.ok ? "holds" : "VIOLATED"} - ${i.detail}`);
  console.log(`  => ${outcome(r)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cases = loadCases(process.argv[2]);
  const results: CaseResult[] = [];
  for (const c of cases) {
    let r: CaseResult;
    try {
      r = await rehearse(c);
      if (c.control?.dropCrash) {
        const steps = c.steps.map((s) =>
          "backfill" in s ? { backfill: { ...s.backfill, crashAfterBatch: undefined } } : s,
        );
        const ctl = await rehearse({ ...c, steps }, "_control");
        r.control = { description: c.control.description, invariants: ctl.invariants };
      }
    } catch (e) {
      r = {
        id: c.id, title: c.title, steps: [], traffic: { old: {}, new: {} }, invariants: [], expectations: [],
        broken: false, clean: false, expectClean: Boolean(c.expectClean), postgres: "?", finishedAt: new Date().toISOString(), error: errText(e),
      };
      console.error(`\n=== ${c.id}: rehearsal crashed: ${r.error}`);
    }
    printResult(r);
    results.push(r);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, "rehearsal.json"), JSON.stringify(results, null, 2));
  const bad = results.filter((r) => !r.expectClean);
  const fixed = results.filter((r) => r.expectClean);
  console.log(`\n${bad.filter((r) => r.broken).length}/${bad.length} cases broke as expected; ${fixed.filter((r) => r.clean).length}/${fixed.length} fixed variants passed`);
  process.exitCode = results.every(asExpected) ? 0 : 1;
}
