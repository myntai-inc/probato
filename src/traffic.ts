import pg from "pg";
import { randomInt } from "node:crypto";
import { genParam, type AppQuery } from "./queries.ts";

export interface PhaseStats {
  ok: number;
  errors: number;
  maxLatencyMs: number;
  errorSamples: Record<string, number>;
}

export interface TrafficOptions {
  workers: number;
  pauseMs: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
}

export const DEFAULT_TRAFFIC: TrafficOptions = {
  workers: 3,
  pauseMs: 2,
  statementTimeoutMs: 500,
  lockTimeoutMs: 500,
};

/** Simulated application version: N workers looping over its queries. */
export class AppTraffic {
  readonly stats = new Map<number, PhaseStats>();
  private running = false;
  private loops: Promise<void>[] = [];

  readonly version: "old" | "new";
  private readonly connectionString: string;
  private readonly queries: AppQuery[];
  private readonly phase: () => number;
  private readonly opts: TrafficOptions;

  constructor(
    version: "old" | "new",
    connectionString: string,
    queries: AppQuery[],
    phase: () => number,
    opts: TrafficOptions = DEFAULT_TRAFFIC,
  ) {
    this.version = version;
    this.connectionString = connectionString;
    this.queries = queries;
    this.phase = phase;
    this.opts = opts;
  }

  async start(): Promise<void> {
    if (this.running) throw new Error(`app-${this.version} is already running`);
    // Connect every worker first, so a failed connect cannot leave loops running.
    const clients: pg.Client[] = [];
    try {
      for (let i = 0; i < this.opts.workers; i++) {
        const client = new pg.Client({
          connectionString: this.connectionString,
          application_name: `app-${this.version}`,
        });
        client.on("error", (e) => {
          this.bucket(this.phase()).errorSamples[`connection: ${e.message}`] = 1;
        });
        clients.push(client);
        await client.connect();
        await client.query(
          `SET statement_timeout = ${this.opts.statementTimeoutMs}; SET lock_timeout = ${this.opts.lockTimeoutMs}`,
        );
      }
    } catch (e) {
      await Promise.all(clients.map((c) => c.end().catch(() => {})));
      throw e;
    }
    this.running = true;
    this.loops = clients.map((c) => this.loop(c));
  }

  async stop(): Promise<void> {
    this.running = false;
    await Promise.all(this.loops);
    this.loops = [];
  }

  private bucket(phase: number): PhaseStats {
    let s = this.stats.get(phase);
    if (!s) {
      s = { ok: 0, errors: 0, maxLatencyMs: 0, errorSamples: {} };
      this.stats.set(phase, s);
    }
    return s;
  }

  private async loop(client: pg.Client): Promise<void> {
    try {
      while (this.running) {
        const q = this.queries[randomInt(this.queries.length)]!;
        const phase = this.phase();
        const t0 = performance.now();
        try {
          await client.query(q.sql, q.params.map(genParam));
          this.bucket(phase).ok++;
        } catch (e) {
          const err = e as { code?: string; message: string };
          const b = this.bucket(phase);
          b.errors++;
          const key = `${q.name}: ${err.code ?? "?"} ${err.message}`;
          b.errorSamples[key] = (b.errorSamples[key] ?? 0) + 1;
        }
        const ms = performance.now() - t0;
        const b = this.bucket(phase);
        b.maxLatencyMs = Math.max(b.maxLatencyMs, Math.round(ms));
        if (this.opts.pauseMs) await new Promise((r) => setTimeout(r, this.opts.pauseMs));
      }
    } finally {
      await client.end();
    }
  }
}
