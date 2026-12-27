/**
 * Which server the entry points connect to. Each one runs in a child process whose
 * sockets are replaced: the first connection attempt is printed and the process exits,
 * so nothing is ever contacted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverAddress } from "./engine.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TRAP = `data:text/javascript,${encodeURIComponent(
  'import net from "node:net"; import fs from "node:fs"; net.Socket.prototype.connect = (port, host) => { fs.writeSync(1, `CONNECT ${host}:${port}\\n`); process.exit(0); };',
)}`;

function run(args: string[], env: Record<string, string>) {
  const { PROBATO_DATABASE_URL: _, ...inherited } = process.env;
  return spawnSync(process.execPath, ["--import", TRAP, ...args], { cwd: ROOT, encoding: "utf8", env: { ...inherited, ...env } });
}

function firstConnection(args: string[], env: Record<string, string>): string {
  const r = run(args, env);
  const m = /^CONNECT (.*)$/m.exec(r.stdout);
  assert.ok(m, `no connection attempt:\n${r.stdout}${r.stderr}`);
  return m[1]!;
}

const decoy = { DATABASE_URL: "postgres://u:p@decoy.invalid:6543/app" };
const cli = () => ["src/cli.ts", "rehearse", "examples/lock-wait/plan.yaml", "--out", mkdtempSync(join(tmpdir(), "probato-test-"))];

test("cli: DATABASE_URL is ignored, --database-url is used", () => {
  assert.equal(firstConnection(cli(), decoy), "localhost:55432");
  assert.equal(firstConnection([...cli(), "--database-url", "postgres://u:p@chosen.invalid:7000/x"], decoy), "chosen.invalid:7000");
});

test("bench: DATABASE_URL is ignored, PROBATO_DATABASE_URL is used", () => {
  assert.equal(firstConnection(["bench/src/rehearse.ts", "04"], decoy), "localhost:55432");
  assert.equal(firstConnection(["bench/src/rehearse.ts", "04"], { ...decoy, PROBATO_DATABASE_URL: "postgres://u:p@db.invalid:5432/x" }), "db.invalid:5432");
});

test("a URL that names no server never falls through to PGHOST", () => {
  const pg = { PGHOST: "decoy.invalid", PGPORT: "6543" };
  for (const url of ["", " ", "localhost:5432/x", "db.example", "postgres:///x", "postgres://u:s3cret@/x"]) {
    const r = run([...cli(), "--database-url", url], pg);
    assert.equal(r.status, 2, url);
    assert.doesNotMatch(r.stdout, /CONNECT/, url);
    assert.match(r.stderr, /--database-url: the database URL must name its server/);
    assert.doesNotMatch(r.stderr, /s3cret/);
    if (url.trim()) assert.doesNotMatch(run(["bench/src/rehearse.ts", "04"], { ...pg, PROBATO_DATABASE_URL: url }).stdout, /CONNECT/, url);
  }
  assert.equal(serverAddress("postgres:///x?host=/tmp&port=5433"), "/tmp:5433");
  assert.equal(firstConnection(["bench/src/rehearse.ts", "04"], { ...pg, PROBATO_DATABASE_URL: "" }), "localhost:55432");
});
