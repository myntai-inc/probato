/**
 * Probato CLI.
 *
 *   node src/cli.ts rehearse <plan.yaml | case.json | case dir>... [--out DIR] [--database-url URL]
 *
 * Exit codes: 0 every claim got a verdict and no safety claim was refuted;
 * 1 a safety claim was refuted (this wins over 2, because it is definite);
 * 2 a plan was invalid, a rehearsal stopped early, a claim was inconclusive,
 * or the CLI itself failed.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPlan, PlanError, type Plan } from "./plan.ts";
import { loadCasePlan } from "./legacy.ts";
import { databaseName, rehearse, DEFAULT_DATABASE_URL } from "./engine.ts";
import { markdownReport } from "./report.ts";
import { VERDICT_TEXT } from "./claims.ts";

const USAGE = `Usage: node src/cli.ts rehearse <plan.yaml | case.json | case dir>... [options]

Rehearse each plan against a disposable database and judge its claims.

Options:
  --out DIR            where to write <name>.md and <name>.json (default: probato-out)
  --database-url URL   admin connection to a disposable server; database probato_<name>
                       is dropped and recreated there for each plan. $DATABASE_URL is
                       not used (default: ${DEFAULT_DATABASE_URL})
  -h, --help           show this help`;

function loadAny(arg: string): Plan {
  if (/\.ya?ml$/i.test(arg)) return loadPlan(arg);
  // A directory: its plan.yaml if it has one, else a bench case.json.
  if (existsSync(arg) && statSync(arg).isDirectory() && existsSync(join(arg, "plan.yaml"))) return loadPlan(join(arg, "plan.yaml"));
  return loadCasePlan(arg);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", default: "probato-out" },
      "database-url": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...files] = positionals;
  if (values.help || !cmd) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  if (cmd !== "rehearse" || !files.length) {
    console.error(USAGE);
    return 2;
  }
  // pg would fall back to PGHOST and PGPORT, so an unset variable in the command line must not get that far.
  if (values["database-url"]?.trim() === "") {
    console.error("--database-url is empty");
    return 2;
  }
  let plans: Plan[];
  try {
    plans = files.map(loadAny);
  } catch (e) {
    if (e instanceof PlanError) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }
  // Compare database names: distinct plan names can map to the same database.
  const dbs = plans.map((p) => databaseName(p));
  const dup = dbs.findIndex((n, i) => dbs.indexOf(n) !== i);
  if (dup >= 0) {
    console.error(`plans "${plans[dbs.indexOf(dbs[dup]!)]!.name}" and "${plans[dup]!.name}" would share database ${dbs[dup]}; give one a distinct name:`);
    return 2;
  }

  const out = resolve(values.out!);
  mkdirSync(out, { recursive: true });
  const databaseUrl = values["database-url"] ?? DEFAULT_DATABASE_URL;
  let refuted = false;
  let undecided = false;
  for (const plan of plans) {
    console.log(`\n=== ${plan.name}: ${plan.title}`);
    const r = await rehearse(plan, { databaseUrl, log: (l) => console.log(l) });
    writeFileSync(join(out, `${plan.name}.json`), JSON.stringify(r, null, 2) + "\n");
    writeFileSync(join(out, `${plan.name}.md`), markdownReport(plan, r));
    if (r.error) console.log(`  stopped early: ${r.error}`);
    for (const c of r.claims) {
      console.log(`  claim ${c.id} (${c.kind}, ${c.source}): ${VERDICT_TEXT[c.verdict]}`);
      for (const x of c.checks) console.log(`      ${x.status}: ${x.evidence}`);
    }
    console.log(`  report: ${join(out, `${plan.name}.md`)}`);
    if (r.claims.some((c) => c.verdict === "refuted")) refuted = true;
    if (r.error || r.claims.some((c) => c.verdict === "inconclusive")) undecided = true;
  }
  return refuted ? 1 : undecided ? 2 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  // Never let a crash exit 1, which means "a safety claim was refuted".
  console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
  process.exitCode = 2;
}
