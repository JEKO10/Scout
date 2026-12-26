// Day 80: runs the tests as if it were another moment, to find the ones that
// only pass at some hours or on some days (just after midnight, on the 1st of
// a month, on a Monday).
//
//   SCOUT_TEST_CLOCK=2027-01-01T00:20:00Z npm test
//
// Every test file starts at that moment and time then runs normally. Both
// clocks move together: JavaScript's (Date) and the one in SQL (now(), also as
// a column's default). Nothing in the database server is changed.
import { createRequire } from "node:module";

import { getColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import pg from "pg";

/** Per table, the columns the database fills with now() */
type NowColumns = Map<string, Set<string>>;

function nowColumns(): NowColumns {
  // Loaded only when the switch is on: env.ts comes before everything else
  const schema = createRequire(__filename)("../../db/schema") as Record<string, unknown>;
  const found: NowColumns = new Map();
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const names = Object.values(getColumns(table))
      .filter((column) => column.hasDefault && column.columnType === "PgTimestamp" && column.default !== undefined)
      .map((column) => column.name);
    found.set(getTableName(table), new Set(names));
  }
  return found;
}

/** Splits at the commas that aren't inside parentheses */
function split(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    if (list[i] === ")") depth--;
    if (list[i] === "," && depth === 0) {
      parts.push(list.slice(from, i));
      from = i + 1;
    }
  }
  return [...parts, list.slice(from)];
}

/** Where the parenthesis opened at `open` closes */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return i;
  }
  return text.length;
}

/** The statement with its now() moved, also where an INSERT leaves a column to its now() default */
export function withMovedNow(text: string, offsetMs: number, defaults: NowColumns): string {
  const moved = `(now() + interval '${offsetMs} milliseconds')`;
  const sql = text.replace(/\bnow\(\)/gi, moved);
  const insert = /insert into "(\w+)"\s*\(([^)]*)\)\s*(values|select(?: distinct)?)\s/i.exec(sql);
  const filled = insert && defaults.get(insert[1]);
  if (!insert || !filled?.size) return sql;

  const [whole, table, list, kind] = insert;
  const columns = split(list).map((name) => name.trim().replace(/"/g, ""));
  // Columns the statement doesn't name go first, so the rest keeps its place
  const missing = [...filled].filter((name) => !columns.includes(name));
  const names = missing.map((name) => `"${name}", `).join("");
  const extra = missing.map(() => `${moved}, `).join("");
  const head = `${sql.slice(0, insert.index)}insert into "${table}" (${names}${list}) ${kind} `;
  let rest = sql.slice(insert.index + whole.length);
  if (kind.toLowerCase() !== "values") return `${head}${extra}${rest}`;

  let rows = "";
  while (rest[0] === "(") {
    const end = closing(rest, 0);
    const values = split(rest.slice(1, end)).map((value, i) => (value.trim() === "default" && filled.has(columns[i]) ? ` ${moved}` : value));
    const separator = /^,\s*(?=\()/.exec(rest.slice(end + 1))?.[0] ?? "";
    rows += `(${extra}${values.join(",")})${separator}`;
    rest = rest.slice(end + 1 + separator.length);
    if (!separator) break;
  }
  return `${head}${rows}${rest}`;
}

type SentQuery = { text?: string };
type QueryClass = { prototype: { submit: (this: SentQuery, connection: unknown) => unknown } };

/** From now on, in this process, it is `moment` */
export function startClockAt(moment: string) {
  const RealDate = Date;
  const start = RealDate.parse(moment);
  if (Number.isNaN(start)) throw new Error("SCOUT_TEST_CLOCK isn't a date.");
  const offsetMs = start - RealDate.now();

  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [target.now() + offsetMs], newTarget),
    get: (target, key) => (key === "now" ? () => target.now() + offsetMs : Reflect.get(target, key)),
  });

  const defaults = nowColumns();
  const { prototype } = (pg as unknown as { Query: QueryClass }).Query;
  const submit = prototype.submit;
  prototype.submit = function (connection) {
    if (this.text) this.text = withMovedNow(this.text, offsetMs, defaults);
    return submit.call(this, connection);
  };
}
