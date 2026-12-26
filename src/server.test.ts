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

test("an empty URL never falls through to PGHOST", () => {
  const pg = { PGHOST: "decoy.invalid", PGPORT: "6543" };
  const r = run([...cli(), "--database-url", ""], pg);
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.stdout, /CONNECT/);
  assert.match(r.stderr, /--database-url is empty/);
  assert.equal(firstConnection(["bench/src/rehearse.ts", "04"], { ...pg, PROBATO_DATABASE_URL: "" }), "localhost:55432");
});
