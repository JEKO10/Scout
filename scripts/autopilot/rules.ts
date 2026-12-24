// The autopilot guard's decisions, kept pure so the refusals are tested on
// their own (tests/autopilotGuard.test.ts). Nothing here reads the
// environment, touches the disk or runs a command. Messages never include a
// URL, password or matched secret.

import { isAbsolute, normalize, relative, resolve, sep } from "node:path";

import { databaseKind } from "../../db/guard";

/** The only branch the guard commits to */
export const AUTOPILOT_BRANCH = "autopilot";

/** Placeholder sign-in server for a local build: never resolvable, never production's */
export const PLACEHOLDER_AUTH_URL = "https://auth.autopilot-build.invalid/neondb/auth";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Throwaway databases for rollback-check: always made and dropped by the guard itself */
export const DISPOSABLE_PREFIX = "scout_mig_autopilot_";
const DISPOSABLE_NAME = /^scout_mig_autopilot_[a-z0-9_]+$/;

function parsed(url: string | undefined): URL | null {
  if (!url) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * Null when `url` is the local scout_test database; otherwise why not.
 * Hard-coded on purpose: host on this machine and database name scout_test,
 * nothing that redirects the connection (db/guard decides that part).
 */
export function testDatabaseProblem(url: string | undefined): string | null {
  const u = parsed(url);
  if (!u) return "no readable test database URL (DATABASE_TEST_URL or TEST_DATABASE_URL in .env.local)";
  if (!LOCAL_HOSTS.has(u.hostname.toLowerCase())) return "the test database isn't on this machine";
  if (databaseKind(url) !== "local-test") return "the test database must be the local scout_test";
  return null;
}

/** The same server, another database (scout_mig_autopilot_* or the maintenance database postgres) */
export function siblingDatabaseUrl(testUrl: string, name: string): string {
  if (testDatabaseProblem(testUrl)) throw new Error("refusing: not the local test database");
  if (name !== "postgres" && !DISPOSABLE_NAME.test(name)) throw new Error("refusing: not a disposable database name");
  const u = new URL(testUrl);
  u.pathname = `/${name}`;
  if (name !== "postgres" && databaseKind(u.toString()) !== "disposable-migration") throw new Error("refusing: not a disposable database");
  return u.toString();
}

export function disposableName(now: number, random: string): string {
  const name = `${DISPOSABLE_PREFIX}${now}_${random.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
  if (!DISPOSABLE_NAME.test(name)) throw new Error("bad disposable database name");
  return name;
}

export function isDisposableName(name: string): boolean {
  return DISPOSABLE_NAME.test(name);
}

/** Null when nothing in the environment names a production or hosted target */
export function productionTargetProblem(env: Record<string, string | undefined>): string | null {
  const target = env.SCOUT_DB_TARGET?.trim();
  if (target && target !== "local-test" && target !== "local-qa" && target !== "disposable-migration") {
    return `SCOUT_DB_TARGET is "${target}": the autopilot never targets that`;
  }
  return null;
}

/**
 * The child process environment: the caller's, with the database pointed at
 * scout_test, the sign-in server at a placeholder, and every value that could
 * name another target removed.
 */
export function localBuildEnv(env: Record<string, string | undefined>, testUrl: string): Record<string, string> {
  if (testDatabaseProblem(testUrl)) throw new Error("refusing: not the local test database");
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value;
  for (const key of ["SCOUT_DB_TARGET", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_DEPLOYMENT_ID", "VERCEL_PROJECT_PRODUCTION_URL", "DATABASE_URL_POOLED", "TEST_DATABASE_URL"]) delete out[key];
  out.DATABASE_URL = testUrl;
  out.DATABASE_TEST_URL = testUrl;
  out.NEON_AUTH_BASE_URL = PLACEHOLDER_AUTH_URL;
  return out;
}

/** A single test file, written the way the suite names them: tests/<name>.test.ts */
export function testFileProblem(path: string): string | null {
  return /^tests\/[A-Za-z0-9_.-]+\.test\.ts$/.test(path.replace(/\\/g, "/")) && !path.includes("..")
    ? null
    : "give one test file as tests/<name>.test.ts";
}

/** Files the autopilot may never commit, whatever it was asked. Every test gets the path lowercased (Windows paths are case-insensitive) */
const FORBIDDEN: { test: (p: string) => boolean; why: string }[] = [
  { test: (p) => p.split("/").some((part) => part.startsWith(".env")), why: "environment file" },
  { test: (p) => p.split("/").some((part) => part === "node_modules"), why: "node_modules" },
  { test: (p) => p === "install.cmd", why: "installer, not part of the project" },
  { test: (p) => /\.(pem|key|p12|pfx)$/i.test(p), why: "key file" },
  { test: (p) => /\.scoutbackup(\.manifest\.json)?$/i.test(p) || /(^|\/)(prod-[^/]*|backups?|scout-backups)\//i.test(p) || /\.(sql\.gz|dump|bak)$/i.test(p), why: "backup" },
  { test: (p) => p.startsWith(".vercel/") || p.startsWith(".autopilot/") || p.startsWith(".next/"), why: "local tool state" },
  // The autopilot doesn't loosen its own rules
  { test: (p) => p.startsWith(".claude/") || p.startsWith("scripts/autopilot/") || p === "scripts/autopilot.ps1" || p === "docs/autopilot.md", why: "autopilot protocol or permissions (owner-only)" },
];

export type PathCheck = { ok: true; path: string } | { ok: false; why: string };

/**
 * One path given to `guard.ts commit`, relative to the repository root.
 * `isDirectory` comes from the disk (null: the path doesn't exist, which is
 * fine for a tracked file being deleted).
 */
export function commitPathProblem(input: string, repoRoot: string, isDirectory: boolean | null): PathCheck {
  const raw = input.trim();
  if (!raw) return { ok: false, why: "empty path" };
  if (/[*?[\]{}]/.test(raw)) return { ok: false, why: "globs aren't allowed: list each file" };
  if (raw.startsWith("-")) return { ok: false, why: "looks like an option" };
  const absolute = isAbsolute(raw) ? normalize(raw) : resolve(repoRoot, raw);
  const rel = relative(repoRoot, absolute);
  if (!rel || rel === ".") return { ok: false, why: "the whole repository (\".\") isn't allowed: list each file" };
  if (rel.startsWith("..") || isAbsolute(rel)) return { ok: false, why: "outside the repository" };
  if (isDirectory) return { ok: false, why: "directories aren't allowed: list each file" };
  const path = rel.split(sep).join("/");
  const forbidden = FORBIDDEN.find((rule) => rule.test(path.toLowerCase()));
  if (forbidden) return { ok: false, why: forbidden.why };
  return { ok: true, path };
}

/** Patterns for things that must never be committed. Only the name is ever reported */
const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "OpenAI API key", re: /\bsk-(proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/ },
  { name: "Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "Neon password", re: /\bnpg_[A-Za-z0-9]{10,}/ },
  { name: "X bearer token", re: /\bAAAAAAAAAAAAAAAAAAAAA[A-Za-z0-9%]{30,}/ },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: "Slack webhook", re: /hooks\.slack\.com\/services\/[A-Za-z0-9/]{20,}/ },
  { name: "GitHub token", re: /\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/ },
  { name: "Paddle API key", re: /\bpdl_(live|sdbx)_[A-Za-z0-9_]{16,}/ },
  { name: "Stripe-style key", re: /\b(sk|rk)_live_[A-Za-z0-9]{16,}/ },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  {
    name: "credential assignment",
    re: /\b[A-Za-z_]*(api[_-]?key|secret|token|password|passwd)[A-Za-z_]*["']?\s*[:=]\s*["'][A-Za-z0-9+/_=.-]{24,}["']/i,
  },
];

/** Connection strings with a real-looking password (placeholders like u:p, user:password, <...>, ${...} pass) */
const CONNECTION = /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqps?):\/\/([^:@\s/]+):([^@\s/]+)@/gi;
const PLACEHOLDER_PASSWORD = /^(p|pw|pass|password|secret|x+|\*+|<[^>]*>|\$\{[^}]*\}|\$[A-Z_]+|%[A-Z_]+%|\.\.\.|changeme|example)$/i;

export type SecretHit = { file: string; line: number; kind: string };

/** Scans the added lines of a unified diff (`git diff --cached`) */
export function findSecrets(diff: string): SecretHit[] {
  const hits: SecretHit[] = [];
  let file = "";
  let line = 0;
  for (const text of diff.split(/\r?\n/)) {
    if (text.startsWith("+++ ")) {
      file = text.replace(/^\+\+\+ (b\/)?/, "");
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (text.startsWith("-")) continue;
    if (text.startsWith("+")) {
      const added = text.slice(1);
      for (const { name, re } of SECRET_PATTERNS) if (re.test(added)) hits.push({ file, line, kind: name });
      for (const match of added.matchAll(CONNECTION)) {
        if (!PLACEHOLDER_PASSWORD.test(match[3])) hits.push({ file, line, kind: "connection string with a password" });
      }
    }
    line++;
  }
  return hits;
}

export function commitMessageProblem(message: string | undefined): string | null {
  if (!message || !message.trim()) return "a commit message is required";
  if (message.length > 2000) return "commit message too long";
  return null;
}

/** The newest migration folder (drizzle/<timestamp>_<name>) and its rollback file name */
export function latestMigration(entries: string[]): { name: string; rollback: string } | null {
  const migrations = entries.filter((e) => /^\d{14}_[a-z0-9_]+$/.test(e)).sort();
  const name = migrations.at(-1);
  return name ? { name, rollback: `${name}.down.sql` } : null;
}
