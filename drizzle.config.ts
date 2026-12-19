import "dotenv/config";

import { defineConfig } from "drizzle-kit";

import { explicitTargetProblem } from "./db/guard";

// Day 64: `.env` holds production's URL, so a command that connects must say
// which database it means, and DATABASE_URL must be that database:
//
//   SCOUT_DB_TARGET=disposable-migration DATABASE_URL=<local scout_mig_…> npx drizzle-kit migrate
//   SCOUT_DB_TARGET=local-test DATABASE_URL=<local scout_test> npx drizzle-kit migrate
//   SCOUT_DB_TARGET=production npx drizzle-kit migrate        (releases only)
//
// `generate` and `check` work on files and need neither.
const problem = explicitTargetProblem(process.env);
const connects = process.argv.some((arg) => ["migrate", "push", "pull", "introspect", "studio"].includes(arg));
if (problem && (connects || process.env.SCOUT_DB_TARGET)) throw new Error(`Refusing to connect: ${problem}.`);

export default defineConfig({
  out: "./drizzle",
  schema: "./db/schema.ts",
  dialect: "postgresql",
  // No target, no credentials: a command that connects can't
  ...(problem ? {} : { dbCredentials: { url: process.env.DATABASE_URL! } }),
});
