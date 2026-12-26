// Day 80: finds code and tests that count on rows arriving in an order nobody
// asked for. Postgres may return the rows of a query without ORDER BY in any
// order; locally it is nearly always insertion order, so "take the first row"
// passes for months and then fails once (day65.test.ts, Day 76).
//
//   SCOUT_TEST_ROW_ORDER=reversed npm test
//
// hands every such result over back to front. A test that only passes without
// it has a hidden order. Off by default; it changes nothing in the database.
import pg from "pg";

/** The words of a statement outside parentheses, strings, quoted names and comments */
function outerWords(text: string): string {
  const bare = text.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, " x ");
  let depth = 0;
  let outer = "";
  for (const char of bare) {
    if (char === "(") depth++;
    if (depth === 0) outer += char;
    if (char === ")") {
      depth--;
      outer += " ";
    }
  }
  return outer.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Whether Postgres is free to return this statement's rows in any order.
 * INSERT ... RETURNING is left alone: Postgres gives back a VALUES list in the
 * order it was written, and the fixtures use that.
 */
export function hasNoRowOrder(text: string): boolean {
  const words = outerWords(text);
  if (/\binsert into\b/.test(words)) return false;
  return /^(select|with|update|delete)\b/.test(words) && !/\border by\b/.test(words);
}

type RunningQuery = { text?: string; _result?: { rows?: unknown[] } };
type QueryClass = { prototype: { handleReadyForQuery: (this: RunningQuery, connection: unknown) => void } };

/** From now on, in this process, unordered results arrive reversed */
export function reverseUnorderedRows() {
  const { prototype } = (pg as unknown as { Query: QueryClass }).Query;
  const deliver = prototype.handleReadyForQuery;
  prototype.handleReadyForQuery = function (connection) {
    if (this.text && this._result?.rows && this._result.rows.length > 1 && hasNoRowOrder(this.text)) this._result.rows.reverse();
    return deliver.call(this, connection);
  };
}
