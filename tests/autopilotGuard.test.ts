// The autopilot guard's refusals (scripts/autopilot/rules.ts). Pure: no
// database, no git, no child processes. Every URL and key below is made up.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import {
  commitMessageProblem,
  commitPathProblem,
  disposableName,
  findSecrets,
  isDisposableName,
  latestMigration,
  localBuildEnv,
  PLACEHOLDER_AUTH_URL,
  productionTargetProblem,
  siblingDatabaseUrl,
  testDatabaseProblem,
  testFileProblem,
} from "@/scripts/autopilot/rules";

const LOCAL = "postgresql://tester:local-pass@localhost:5432/scout_test";
const REPO = join("D:", "repo");

test("guard: only the local scout_test is a test database", () => {
  assert.equal(testDatabaseProblem(LOCAL), null);
  assert.equal(testDatabaseProblem("postgresql://t:p@127.0.0.1:5433/scout_test"), null);
  for (const url of [
    undefined,
    "",
    "not a url",
    "postgresql://t:p@ep-lingering-grass-123.eu-central-1.aws.neon.tech/neondb",
    "postgresql://t:p@ep-withered-rice-1.neon.tech/scout_test",
    "postgresql://t:p@db.example.com:5432/scout_test",
    "postgresql://t:p@localhost:5432/scout_qa",
    "postgresql://t:p@localhost:5432/neondb",
    "postgresql://t:p@localhost:5432/scout_test?host=ep-lingering-grass.neon.tech",
    "mysql://t:p@localhost/scout_test",
  ]) {
    assert.ok(testDatabaseProblem(url), `refused: ${url}`);
  }
});

test("guard: sibling databases are only postgres or scout_mig_autopilot_* on the same local server", () => {
  const name = disposableName(1766000000000, "Ab-12cd");
  assert.match(name, /^scout_mig_autopilot_1766000000000_ab12cd$/);
  assert.ok(isDisposableName(name));
  assert.match(siblingDatabaseUrl(LOCAL, name), new RegExp(`@localhost:5432/${name}$`));
  assert.match(siblingDatabaseUrl(LOCAL, "postgres"), /@localhost:5432\/postgres$/);
  for (const bad of ["scout_test", "scout_qa", "neondb", "scout_mig_other", "scout_mig_autopilot_x; drop database scout_test", 'scout_mig_autopilot_a"b']) {
    assert.throws(() => siblingDatabaseUrl(LOCAL, bad), /refusing/, bad);
    assert.equal(isDisposableName(bad), false, bad);
  }
  assert.throws(() => siblingDatabaseUrl("postgresql://t:p@ep-lingering-grass.neon.tech/neondb", "postgres"), /refusing/);
});

test("guard: a production or hosted SCOUT_DB_TARGET stops every subcommand", () => {
  assert.equal(productionTargetProblem({}), null);
  for (const ok of ["local-test", "local-qa", "disposable-migration", ""]) assert.equal(productionTargetProblem({ SCOUT_DB_TARGET: ok }), null, ok);
  for (const bad of ["production", "hosted-dev", " production ", "anything"]) assert.ok(productionTargetProblem({ SCOUT_DB_TARGET: bad }), bad);
});

test("guard: the build environment points only at scout_test and a placeholder sign-in server", () => {
  const env = localBuildEnv(
    {
      DATABASE_URL: "postgresql://t:p@ep-lingering-grass.neon.tech/neondb",
      NEON_AUTH_BASE_URL: "https://ep-lingering-grass.neonauth.example/neondb/auth",
      SCOUT_DB_TARGET: "production",
      VERCEL: "1",
      VERCEL_DEPLOYMENT_ID: "dpl_x",
      DATABASE_URL_POOLED: "postgresql://t:p@ep-lingering-grass-pooler.neon.tech/neondb",
      PATH: "/bin",
    },
    LOCAL,
  );
  assert.equal(env.DATABASE_URL, LOCAL);
  assert.equal(env.NEON_AUTH_BASE_URL, PLACEHOLDER_AUTH_URL);
  assert.doesNotMatch(PLACEHOLDER_AUTH_URL, /lingering/);
  for (const gone of ["SCOUT_DB_TARGET", "VERCEL", "VERCEL_DEPLOYMENT_ID", "DATABASE_URL_POOLED"]) assert.equal(env[gone], undefined, gone);
  assert.equal(env.PATH, "/bin");
  assert.throws(() => localBuildEnv({}, "postgresql://t:p@ep-lingering-grass.neon.tech/neondb"), /refusing/);
});

test("guard: test-file takes exactly one tests/<name>.test.ts", () => {
  assert.equal(testFileProblem("tests/day66.test.ts"), null);
  assert.equal(testFileProblem("tests\\day66.test.ts"), null);
  for (const bad of ["", "tests/*.test.ts", "tests/../db/guard.ts", "tests/helpers/db.ts", "db/guard.test.ts", "tests/a.test.ts tests/b.test.ts", "tests/a.test.ts;rm", "--test"]) {
    assert.ok(testFileProblem(bad), bad);
  }
});

test("guard: commit refuses ., globs, directories, files outside the repo and forbidden files", () => {
  const ok = (p: string, dir: boolean | null = false) => commitPathProblem(p, REPO, dir);
  assert.deepEqual(ok("lib/x.ts"), { ok: true, path: "lib/x.ts" });
  assert.deepEqual(ok("docs\\reports\\day-67.md"), { ok: true, path: "docs/reports/day-67.md" });
  assert.deepEqual(ok("lib/deleted.ts", null), { ok: true, path: "lib/deleted.ts" });
  const refused: [string, boolean | null, RegExp][] = [
    [".", true, /whole repository/],
    ["./", true, /whole repository/],
    ["", false, /empty/],
    ["*", false, /globs/],
    ["lib/*.ts", false, /globs/],
    ["lib/[ab].ts", false, /globs/],
    ["lib", true, /directories/],
    ["../other/file.ts", false, /outside/],
    [join("C:", "elsewhere", "file.ts"), false, /outside/],
    ["-A", false, /option/],
    [".env", false, /environment/],
    [".env.local", false, /environment/],
    ["config/.env.production", false, /environment/],
    ["install.cmd", false, /installer/],
    ["certs/server.pem", false, /key file/],
    ["keys/id.key", false, /key file/],
    ["scout-20261219.scoutbackup", false, /backup/],
    ["scout-20261219.scoutbackup.manifest.json", false, /backup/],
    ["prod-dump/profiles.csv", false, /backup/],
    ["backups/x.csv", false, /backup/],
    ["node_modules/pg/index.js", false, /node_modules/],
    [".vercel/project.json", false, /local tool/],
    [".autopilot/logs/a.log", false, /local tool/],
    [".claude/settings.json", false, /owner-only/],
    ["scripts/autopilot/guard.ts", false, /owner-only/],
    ["scripts/autopilot.ps1", false, /owner-only/],
    ["docs/AUTOPILOT.md", false, /owner-only/],
    // Windows paths are case-insensitive: another spelling is the same file
    ["docs/autopilot.md", false, /owner-only/],
    ["Docs/Autopilot.MD", false, /owner-only/],
    [".Claude/settings.json", false, /owner-only/],
    [".CLAUDE/agents/day-reviewer.md", false, /owner-only/],
    ["Scripts/AutoPilot/guard.ts", false, /owner-only/],
    ["SCRIPTS/AUTOPILOT.PS1", false, /owner-only/],
    [".ENV.local", false, /environment/],
    ["Install.CMD", false, /installer/],
    ["Node_Modules/pg/index.js", false, /node_modules/],
    ["Backups/x.csv", false, /backup/],
    ["dump.SCOUTBACKUP", false, /backup/],
    [".Vercel/project.json", false, /local tool/],
  ];
  for (const [path, dir, why] of refused) {
    const result = ok(path, dir);
    assert.equal(result.ok, false, path);
    if (!result.ok) assert.match(result.why, why, path);
  }
});

test("guard: commit messages are required", () => {
  assert.equal(commitMessageProblem("Day 67: billing"), null);
  assert.ok(commitMessageProblem(undefined));
  assert.ok(commitMessageProblem("   "));
  assert.ok(commitMessageProblem("x".repeat(2001)));
});

const diff = (lines: string[]) => ["diff --git a/f.ts b/f.ts", "--- a/f.ts", "+++ b/f.ts", "@@ -1,0 +10,9 @@", ...lines].join("\n");

test("guard: the secret scan finds keys, tokens and connection strings in added lines only", () => {
  const cases: [string, string][] = [
    ['const k = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";', "OpenAI API key"],
    ['const k = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz";', "Anthropic API key"],
    ["DATABASE_URL=postgresql://neondb_owner:npg_AbCdEf123456@ep-x.neon.tech/neondb", "Neon password"],
    ["url = postgres://admin:S3cretPassw0rd@localhost:5432/scout_test", "connection string with a password"],
    ["X_BEARER_TOKEN=AAAAAAAAAAAAAAAAAAAAAMLheAAAAAAA0%2BuSeid%2BULvsea4JtiGRiSDSJSI", "X bearer token"],
    ['slack("xoxb-1234567890-abcdefghij")', "Slack token"],
    ["https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX", "Slack webhook"],
    ["token: ghp_abcdefghijklmnopqrstuvwxyz0123456789", "GitHub token"],
    ["PADDLE_API_KEY=pdl_live_apikey_01abcdefghijklmnop", "Paddle API key"],
    ["-----BEGIN RSA PRIVATE KEY-----", "private key"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "JWT"],
    ['const apiKey = "Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cQ==";', "credential assignment"],
  ];
  for (const [line, kind] of cases) {
    const hits = findSecrets(diff([`+${line}`]));
    assert.ok(hits.some((h) => h.kind === kind), `${kind}: ${JSON.stringify(hits)}`);
    assert.equal(hits[0]?.file, "f.ts");
    assert.equal(hits[0]?.line, 10);
  }
  // Removed lines and context are not new secrets
  assert.deepEqual(findSecrets(diff(["-const k = \"sk-proj-abcdefghijklmnopqrstuvwxyz123456\";", " sk-proj-abcdefghijklmnopqrstuvwxyz123456"])), []);
});

test("guard: placeholders and ordinary code are not secrets", () => {
  for (const line of [
    'assert.equal(databaseKind("postgres://u:p@host/db"), "hosted-other");',
    "DATABASE_URL=postgresql://user:password@localhost:5432/scout_test",
    "postgresql://<user>:<password>@<host>/<db>",
    "postgres://${USER}:${PASSWORD}@localhost/scout_test",
    "const token = await getToken();",
    "process.env.OPENAI_API_KEY",
    'const key = "sk-short";',
    "export const MAX_TOKENS = 6000;",
  ]) {
    assert.deepEqual(findSecrets(diff([`+${line}`])), [], line);
  }
});

test("guard: the newest migration is the last timestamped folder", () => {
  assert.deepEqual(latestMigration(["rollbacks", "20261218104839_trend_snapshots", "20261219171016_beta_grants", "meta"]), {
    name: "20261219171016_beta_grants",
    rollback: "20261219171016_beta_grants.down.sql",
  });
  assert.equal(latestMigration(["rollbacks"]), null);
});
