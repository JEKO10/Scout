// Day 83: `next dev` on the local scout_qa database with nothing that costs
// money: no OpenAI, X, Slack or Paddle key reaches the server, whatever .env
// holds. Changes no file. See docs/qa-session.md.
//
//   npx tsx scripts/qa/dev.ts                    the testers' flags (docs/flags.md, section 1)
//   npx tsx scripts/qa/dev.ts --flags none|panels|csp|public
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { parse } from "dotenv";

import { authProblem, FLAG_SETS, type FlagSet, qaDatabase, qaServerEnv } from "./target";

const REPO = resolve(__dirname, "..", "..");
const fileValues = (name: string): Record<string, string | undefined> => (existsSync(join(REPO, name)) ? parse(readFileSync(join(REPO, name))) : {});

function fail(why: string): never {
  console.error(`REFUSED: ${why}. The server wasn't started.`);
  process.exit(1);
}

const { values } = parseArgs({ options: { flags: { type: "string", default: "testers" } } });
if (!Object.hasOwn(FLAG_SETS, values.flags)) fail(`--flags must be one of: ${Object.keys(FLAG_SETS).join(", ")}`);
const flags = values.flags as FlagSet;

const local = fileValues(".env.local");
const target = qaDatabase(process.env, process.env.TEST_DATABASE_URL ?? process.env.DATABASE_TEST_URL ?? local.TEST_DATABASE_URL ?? local.DATABASE_TEST_URL);
if ("problem" in target) fail(target.problem);
const auth = fileValues(".env.qa.local");
const problem = authProblem(auth);
if (problem) fail(problem);

console.log(`Scout on the local scout_qa database. OpenAI, X, Slack and Paddle are off.\nFlags on (${flags}): ${FLAG_SETS[flags].join(", ") || "none"}\n`);
const server = spawn(process.execPath, [join(REPO, "node_modules/next/dist/bin/next"), "dev"], {
  cwd: REPO,
  env: qaServerEnv(process.env, target.url, auth, flags) as NodeJS.ProcessEnv,
  stdio: "inherit",
});
server.on("exit", (code) => process.exit(code ?? 0));
