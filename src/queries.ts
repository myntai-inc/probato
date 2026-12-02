import { randomInt } from "node:crypto";

export interface AppQuery {
  name: string;
  sql: string;
  params: string[];
}

/**
 * Parse a queries.{old,new}.sql file. Each query is introduced by
 *   -- name: <name>
 *   -- params: <gen> <gen> ...   (one generator per $n, optional)
 * Generators: int:<min>:<max>, email, text, pick:<a>,<b>,...
 */
export function parseQueries(src: string): AppQuery[] {
  const out: AppQuery[] = [];
  let cur: AppQuery | null = null;
  for (const line of src.split("\n")) {
    const name = line.match(/^--\s*name:\s*(\S+)/);
    const params = line.match(/^--\s*params:\s*(.*)$/);
    if (name) {
      if (cur) out.push(cur);
      cur = { name: name[1]!, sql: "", params: [] };
    } else if (params && cur) {
      cur.params = params[1]!.trim().split(/\s+/).filter(Boolean);
    } else if (cur && !line.startsWith("--")) {
      cur.sql += line + "\n";
    }
  }
  if (cur) out.push(cur);
  return out.map((q) => ({ ...q, sql: q.sql.trim().replace(/;\s*$/, "") }));
}

export function genParam(gen: string): string | number {
  const [kind, ...rest] = gen.split(":");
  switch (kind) {
    case "int": {
      const [min, max] = rest.map(Number);
      return randomInt(min!, max! + 1);
    }
    case "email":
      return `Person${randomInt(1e9)}@Example.com`;
    case "text":
      return `t${randomInt(1e9)}`;
    case "pick": {
      const opts = rest.join(":").split(",");
      return opts[randomInt(opts.length)]!;
    }
    default:
      throw new Error(`unknown param generator: ${gen}`);
  }
}
