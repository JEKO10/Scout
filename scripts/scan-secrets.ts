// Day 76: looks for committed secrets with the autopilot guard's patterns, in
// the current commit and in every commit of every local branch. Report only:
// it changes nothing, reads only what is in Git (never .env files on disk) and
// prints file, line and kind, never the text that matched.
//
//   npx tsx scripts/scan-secrets.ts
//
// Test values that look like keys are listed too: look at each one. A real
// one must be revoked at its provider; deleting it from Git isn't enough.
import { execFileSync } from "node:child_process";

import { findSecrets } from "./autopilot/rules";

/** Git's id of an empty folder: a diff against it lists every line of every file */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const DIFF = ["--unified=0", "--no-color", "--no-ext-diff"];

/** `git log -p --format="commit %H"` (newest first) → "file  kind" with the commit that added it first */
export function secretsInHistory(log: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const text of log.split(/^commit (?=[0-9a-f]{40}$)/m).slice(1)) {
    for (const hit of findSecrets(text)) found.set(`${hit.file}  ${hit.kind}`, text.slice(0, 7));
  }
  return found;
}

/** Files that should never have been committed, whatever is in them */
export function sensitiveFiles(files: string[]): string[] {
  return [...new Set(files)].filter((file) => /(^|\/)\.env(?!\.example$)|\.(pem|key|p12|pfx|scoutbackup)$/i.test(file));
}

function main() {
  const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });

  const current = findSecrets(git(["diff", ...DIFF, EMPTY_TREE, "HEAD"]));
  console.log(`Current commit: ${current.length} possible secret(s)`);
  for (const hit of current) console.log(`  ${hit.file}:${hit.line}  ${hit.kind}`);

  const past = secretsInHistory(git(["log", "--all", "-p", "--format=commit %H", ...DIFF]));
  console.log(`History: ${past.size} file(s) with a possible secret`);
  for (const [what, commit] of past) console.log(`  ${commit}  ${what}`);

  const sensitive = sensitiveFiles(git(["log", "--all", "--name-only", "--format="]).split(/\r?\n/));
  console.log(`Env, key or backup files ever committed: ${sensitive.length ? sensitive.join(", ") : "none"}`);
}

if (process.argv[1]?.endsWith("scan-secrets.ts")) main();
