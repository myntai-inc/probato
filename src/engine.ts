/**
 * Rehearse one plan against a real Postgres: create a fresh database, load the
 * schema and seed, run the steps (app traffic, migrations, backfills, held
 * transactions), evaluate invariants, then judge each claim.
 */
import pg from "pg";
import { relative } from "node:path";
import { parseQueries } from "./queries.ts";
import { AppTraffic, type PhaseStats, type TrafficOptions } from "./traffic.ts";
import { describeStep, readPlanFile, type Plan, type Step, type Version } from "./plan.ts";
import { judgeClaims, type ClaimResult } from "./claims.ts";
import { notReproduced } from "./report.ts";

/** The compose service. `$DATABASE_URL` is never read: rehearsing drops and creates databases, and that variable often names a real server. */
export const DEFAULT_DATABASE_URL = "postgres://postgres:probato@localhost:55432/postgres";

interface HoldFailure {
  error: string;
  code?: string;
}

export interface StepResult {
  index: number;
  step: Step;
  ok: boolean;
  ms: number;
  error?: string;
  /** SQLSTATE of the error, when Postgres raised it. */
  code?: string;
  detail?: string;
}

export interface InvariantResult {
  name: string;
  ok: boolean;
  detail: string;
  /** The invariant query itself failed, so it says nothing about the data. */
  error?: boolean;
  /** Step index of a `check` step; absent when evaluated at the end. */
  atStep?: number;
}

/** What the rehearsal actually ran on, recorded so the report can state it. */
export interface Conditions {
  postgres: string;
  tables: { name: string; rows: number }[];
  extensions: string[];
  traffic: TrafficOptions;
}

export interface RehearsalResult {
  plan: { name: string; title: string; dir: string };
  database: string;
  /** host:port the rehearsal connected to. Never the URL, which can carry a password. */
  server: string;
  startedAt: string;
  finishedAt: string;
  conditions?: Conditions;
  steps: StepResult[];
  traffic: Record<Version, Record<number, PhaseStats>>;
  /** Which app versions were started at some point. */
  trafficStarted: Version[];
  invariants: InvariantResult[];
  claims: ClaimResult[];
  /** Conditions this rehearsal did not reproduce; every verdict is limited by them. */
  notReproduced: string[];
  /** Every step ok, every invariant holds, no app query error. */
  clean: boolean;
  /** The rehearsal could not run to the end (setup failed, connection lost). */
  error?: string;
}

export interface RehearseOptions {
  databaseUrl?: string;
  /** Appended to the database name, so one plan can be rehearsed twice without clashing. */
  dbSuffix?: string;
  log?: (line: string) => void;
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

export function errText(e: unknown): string {
  const err = e as { code?: string; message: string; detail?: string };
  return `${err.code ?? "?"} ${err.message}${err.detail ? ` (${err.detail})` : ""}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function dbUrl(adminUrl: string, name: string): string {
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  return u.toString();
}

export function databaseName(plan: Plan, suffix = ""): string {
  return `probato_${plan.name.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`.slice(0, 50) + suffix;
}

/**
 * host:port that `url` resolves to, without connecting. Safe to print: no user, password or database.
 * Throws unless the URL names its server: pg fills a missing host from PGHOST, so an empty
 * string or `localhost:5432/x` (no scheme) would reach a server nobody named.
 */
export function serverAddress(url: string): string {
  const u = /^postgres(ql)?:\/\//i.test(url) && URL.canParse(url) ? new URL(url) : undefined;
  if (!u?.hostname && !u?.searchParams.get("host")) {
    throw new Error("the database URL must name its server, for example postgres://user:password@localhost:5432/postgres");
  }
  const { host, port } = new pg.Client({ connectionString: url });
  return `${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** Probato itself cannot go on; the message is complete and needs no SQLSTATE in front. */
class RehearsalStop extends Error {}

/** Open the admin connection, naming the server when nothing listens there. */
async function connectAdmin(url: string): Promise<pg.Client> {
  try {
    return await connect(url, "admin");
  } catch (e) {
    if ((e as { code?: string }).code !== "ECONNREFUSED") throw e;
    const hint = url === DEFAULT_DATABASE_URL ? "; start the disposable database with `docker compose up -d --wait db`" : "";
    throw Object.assign(new Error(`nothing is listening on ${serverAddress(url)}${hint}`), { code: "ECONNREFUSED" });
  }
}

/**
 * Migration files and held SQL run inside BEGIN ... COMMIT. A statement that refuses
 * that (CREATE INDEX CONCURRENTLY and VACUUM: 25001; a DO block or procedure that
 * commits: 2D000) fails because of how Probato runs it, so the failure says nothing
 * about the change. Returns why the rehearsal has to stop, or undefined.
 */
export function transactionLimit(r: StepResult): string | undefined {
  if (r.ok || (r.code !== "25001" && r.code !== "2D000")) return undefined;
  if (!("migrate" in r.step || "hold" in r.step)) return undefined;
  const what = "migrate" in r.step ? "each migration file" : "a hold's SQL";
  return `step ${r.index} (${describeStep(r.step)}) has a statement that cannot run inside a transaction, and Probato runs ${what} in one. This is a limit of Probato, not a finding about the change. Postgres said: ${r.error}`;
}

/** Apply one migration file in its own transaction, retrying on lock_timeout if asked to. */
async function runMigration(url: string, sql: string, s: Extract<Step, { migrate: string }>): Promise<string | undefined> {
  const retries = s.retries ?? 0;
  let lockTimeouts = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      await withClient(url, "migrate", async (c) => {
        try {
          await c.query("BEGIN");
          if (s.lockTimeoutMs !== undefined) await c.query(`SET LOCAL lock_timeout = ${s.lockTimeoutMs}`);
          if (s.statementTimeoutMs !== undefined) await c.query(`SET LOCAL statement_timeout = ${s.statementTimeoutMs}`);
          await c.query(sql);
          await c.query("COMMIT");
        } catch (e) {
          await c.query("ROLLBACK").catch(() => {});
          throw e;
        }
      });
      return lockTimeouts ? `succeeded on attempt ${attempt + 1} after ${lockTimeouts} lock timeout(s)` : undefined;
    } catch (e) {
      if ((e as { code?: string }).code === "55P03" && attempt < retries) {
        lockTimeouts++;
        await sleep(s.retryDelayMs ?? 0);
        continue;
      }
      if (lockTimeouts) (e as Error).message += ` [after ${attempt + 1} attempts]`;
      throw e;
    }
  }
}

/**
 * Batched backfill job. Each batch commits on its own, then the job saves its
 * checkpoint in a separate statement. With crashAfterBatch = k the worker dies
 * after batch k commits and before the checkpoint is saved; a new worker
 * resumes from the last saved checkpoint.
 */
async function runBackfill(plan: Plan, url: string, b: Extract<Step, { backfill: unknown }>["backfill"]): Promise<string> {
  const batchSql = readPlanFile(plan, b.sql);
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

/**
 * Open a transaction, run the hold's SQL, and keep the transaction open for
 * `ms` in the background. Resolves once the SQL has run, with the relation
 * locks the transaction holds; the returned promise `released` settles when
 * it commits, with the error if the COMMIT failed (a deferred constraint, or
 * a connection lost during the hold), so the step can be marked as failed.
 */
async function startHold(url: string, h: { sql: string; ms: number }): Promise<{ detail: string; released: Promise<HoldFailure | undefined> }> {
  const c = await connect(url, "hold");
  try {
    await c.query("BEGIN");
    await c.query(h.sql);
    const locks = await c.query(
      "SELECT relation::regclass::text AS rel, mode FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'relation' AND granted AND relation::regclass::text NOT LIKE 'pg\\_%' ORDER BY 1, 2",
    );
    const held = locks.rows.map((r) => `${r.rel} ${r.mode}`).join(", ") || "no relation locks";
    const released = (async () => {
      await sleep(h.ms);
      let failure: HoldFailure | undefined;
      try {
        await c.query("COMMIT");
      } catch (e) {
        failure = { error: `the held transaction failed at COMMIT: ${errText(e)}`, code: (e as { code?: string }).code };
      }
      await c.end().catch(() => {});
      return failure;
    })();
    return { detail: `holding ${held} for ${h.ms}ms`, released };
  } catch (e) {
    await c.end().catch(() => {});
    throw e;
  }
}

async function evalInvariant(url: string, inv: { name: string; sql: string }): Promise<InvariantResult> {
  return withClient(url, "check", async (check) => {
    try {
      const row = (await check.query(inv.sql)).rows[0];
      if (!row || !("ok" in row)) return { name: inv.name, ok: false, error: true, detail: "invariant query returned no `ok` column" };
      return { name: inv.name, ok: Boolean(row.ok), detail: String(row.detail ?? "") };
    } catch (e) {
      return { name: inv.name, ok: false, error: true, detail: `invariant query failed: ${errText(e)}` };
    }
  });
}

/** Server and extensions, recorded before the steps. Nothing here scans table data. */
async function recordConditions(url: string, postgres: string, traffic: TrafficOptions): Promise<Conditions> {
  return withClient(url, "conditions", async (c) => {
    const ext = await c.query("SELECT extname || ' ' || extversion AS e FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1");
    return { postgres, tables: [], extensions: ext.rows.map((r) => String(r.e)), traffic };
  });
}

/**
 * Exact row counts, taken after the last step: counting right after the seed
 * would scan every table first (setting hint bits, warming the cache) and
 * change the timing of the steps being rehearsed.
 */
async function countRows(url: string): Promise<Conditions["tables"]> {
  return withClient(url, "conditions", async (c) => {
    const rels = await c.query(
      "SELECT format('%I.%I', n.nspname, cl.relname) AS name FROM pg_class cl JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE cl.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%' AND NOT cl.relispartition AND cl.relname <> 'probato_job_state' ORDER BY 1",
    );
    const tables: Conditions["tables"] = [];
    for (const r of rels.rows) {
      const n = await c.query(`SELECT count(*)::bigint AS n FROM ${r.name}`);
      tables.push({ name: String(r.name).replace(/^public\./, ""), rows: Number(n.rows[0].n) });
    }
    return tables;
  });
}

export async function rehearse(plan: Plan, opts: RehearseOptions = {}): Promise<RehearsalResult> {
  const adminUrl = opts.databaseUrl ?? DEFAULT_DATABASE_URL;
  const log = opts.log ?? (() => {});
  const database = databaseName(plan, opts.dbSuffix);
  const startedAt = new Date().toISOString();
  const result: RehearsalResult = {
    // Relative, so a shared report does not carry the author's home directory.
    plan: { name: plan.name, title: plan.title, dir: relative(process.cwd(), plan.dir) || "." },
    database,
    server: serverAddress(adminUrl),
    startedAt,
    finishedAt: startedAt,
    steps: [],
    traffic: { old: {}, new: {} },
    trafficStarted: [],
    invariants: [],
    claims: [],
    notReproduced: [],
    clean: false,
  };

  let phase = -1;
  const apps: Partial<Record<Version, AppTraffic>> = {};
  const running = new Set<Version>();
  const holds: { res: StepResult; released: Promise<HoldFailure | undefined> }[] = [];
  try {
    log(`  database ${database} on ${result.server} (dropped and recreated on every run)`);
    const admin = await connectAdmin(adminUrl);
    let postgres: string;
    try {
      postgres = (await admin.query("SHOW server_version")).rows[0].server_version as string;
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${database}`);
    } finally {
      await admin.end().catch(() => {});
    }
    const url = dbUrl(adminUrl, database);
    await withClient(url, "setup", async (setup) => {
      await setup.query(readPlanFile(plan, plan.schema));
      if (plan.seed) await setup.query(readPlanFile(plan, plan.seed));
    });
    result.conditions = await recordConditions(url, postgres, plan.traffic);

    for (const v of ["old", "new"] as const) {
      const f = plan.queries[v];
      if (f) apps[v] = new AppTraffic(v, url, parseQueries(readPlanFile(plan, f)), () => phase, plan.traffic);
    }
    const checked = new Set<string>();

    for (const [index, step] of plan.steps.entries()) {
      phase = index;
      const t0 = performance.now();
      const res: StepResult = { index, step, ok: true, ms: 0 };
      try {
        if ("sleep" in step) {
          await sleep(step.sleep);
        } else if ("traffic" in step) {
          const app = apps[step.traffic]!;
          if (step.action === "start") {
            await app.start();
            running.add(step.traffic);
            if (!result.trafficStarted.includes(step.traffic)) result.trafficStarted.push(step.traffic);
          } else {
            await app.stop();
            running.delete(step.traffic);
          }
        } else if ("migrate" in step) {
          res.detail = await runMigration(url, readPlanFile(plan, step.migrate), step);
        } else if ("backfill" in step) {
          res.detail = await runBackfill(plan, url, step.backfill);
        } else if ("hold" in step) {
          const h = await startHold(url, step.hold);
          holds.push({ res, released: h.released });
          res.detail = h.detail;
        } else if ("check" in step) {
          const inv = plan.invariants.find((i) => i.name === step.check)!;
          const r = await evalInvariant(url, inv);
          result.invariants.push({ ...r, atStep: index });
          checked.add(inv.name);
          res.detail = `${r.error ? "ERROR" : r.ok ? "holds" : "VIOLATED"}: ${r.detail}`;
        }
      } catch (e) {
        res.ok = false;
        res.error = errText(e);
        res.code = (e as { code?: string }).code;
      }
      res.ms = Math.round(performance.now() - t0);
      result.steps.push(res);
      log(`  [${index}] ${describeStep(step)}: ${res.ok ? "ok" : `FAILED ${res.error}`} (${res.ms}ms)${res.detail ? `\n        ${res.detail}` : ""}`);
      // The procedure under test never ran, so nothing after this step could support a verdict.
      const limit = transactionLimit(res);
      if (limit) throw new RehearsalStop(limit);
    }
    for (const v of running) await apps[v]!.stop();
    running.clear();
    for (const { res, released } of holds) {
      const failure = await released;
      if (!failure) continue;
      res.ok = false;
      res.error = failure.error;
      res.code = failure.code;
      log(`  [${res.index}] ${describeStep(res.step)}: FAILED ${failure.error}`);
    }
    for (const inv of plan.invariants) if (!checked.has(inv.name)) result.invariants.push(await evalInvariant(url, inv));
    result.conditions.tables = await countRows(url);
  } catch (e) {
    result.error = e instanceof RehearsalStop ? e.message : errText(e);
  } finally {
    for (const v of running) await apps[v]!.stop().catch(() => {});
    await Promise.allSettled(holds.map((h) => h.released));
  }

  for (const v of ["old", "new"] as const) if (apps[v]) result.traffic[v] = Object.fromEntries(apps[v]!.stats);
  result.clean =
    !result.error &&
    result.steps.length === plan.steps.length &&
    result.steps.every((s) => s.ok) &&
    result.invariants.every((i) => i.ok) &&
    (["old", "new"] as const).every((v) => Object.values(result.traffic[v]).every((s) => s.errors === 0));
  result.claims = judgeClaims(plan, result);
  result.notReproduced = notReproduced(plan, result);
  result.finishedAt = new Date().toISOString();
  return result;
}
