// Day 66b3: an error as one line safe for server logs. Drizzle's query errors
// put every parameter of the failed query in their message, and those are the
// user's drafts, replies and posts. The SQL and the database's error code and
// names (constraint, table, column) are kept, which say what failed. Values
// never are, and neither is the database's message, which can quote a value
// ('invalid input syntax for type integer: "…"').

const MAX_LENGTH = 500;
const NAME_FIELDS = ["code", "constraint", "table", "column"] as const;

function isQueryError(error: Error): error is Error & { query: unknown } {
  return error.name === "DrizzleQueryError" || ("query" in error && "params" in error);
}

export function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return typeof error === "string" ? error.slice(0, MAX_LENGTH) : "unknown error";
  if (isQueryError(error)) {
    const cause = error.cause;
    const names =
      typeof cause === "object" && cause !== null
        ? NAME_FIELDS.flatMap((field) => {
            const value = (cause as Record<string, unknown>)[field];
            return typeof value === "string" && value.length <= 63 ? [`${field}=${value}`] : [];
          })
        : [];
    return `Failed query (values hidden): ${String(error.query).slice(0, MAX_LENGTH)}${names.length ? `; ${names.join(" ")}` : ""}`;
  }
  return error.message.slice(0, MAX_LENGTH);
}
