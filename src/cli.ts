/**
 * Probato CLI.
 *
 *   node src/cli.ts rehearse <plan.yaml | case.json | case dir>... [--out DIR] [--database-url URL]
 *
 * Exit codes: 0 every claim got a verdict and no safety claim was refuted;
 * 1 a safety claim was refuted; 2 a plan was invalid, the rehearsal stopped
 * early, or a claim was inconclusive.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPlan, PlanError, type Plan } from "./plan.ts";
import { loadCasePlan } from "./legacy.ts";
import { rehearse, DEFAULT_DATABASE_URL } from "./engine.ts";
import { markdownReport } from "./report.ts";
import { VERDICT_TEXT } from "./claims.ts";

const USAGE = `Usage: node src/cli.ts rehearse <plan.yaml | case.json | case dir>... [options]

Rehearse each plan against a disposable database and judge its claims.

Options:
  --out DIR            where to write <name>.md and <name>.json (default: probato-out)
  --database-url URL   admin connection; a database per plan is created there
                       (default: $DATABASE_URL or ${DEFAULT_DATABASE_URL})
  -h, --help           show this help`;

function loadAny(arg: string): Plan {
  return /\.ya?ml$/i.test(arg) ? loadPlan(arg) : loadCasePlan(arg);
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
  const names = plans.map((p) => p.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) {
    console.error(`two plans share the name "${dup}"; set a distinct name: in one of them`);
    return 2;
  }

  const out = resolve(values.out!);
  mkdirSync(out, { recursive: true });
  const databaseUrl = values["database-url"] ?? process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  let code = 0;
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
    if (r.error || r.claims.some((c) => c.verdict === "inconclusive")) code = Math.max(code, 2);
    else if (r.claims.some((c) => c.verdict === "refuted")) code = Math.max(code, 1);
  }
  return code;
}

process.exitCode = await main(process.argv.slice(2));
