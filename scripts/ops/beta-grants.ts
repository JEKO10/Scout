// Day 65: who may use Scout during the private beta. Works on the database
// directly, so it also works when nobody can get into the app.
//
//   npx tsx --conditions react-server scripts/ops/beta-grants.ts list
//   … missing                                   profiles without a grant (they can't get in)
//   … invite  --email a@b.c --days 30 --by me   free Starter for 30 days, claimed by their verified email
//   … account --email a@b.c --profile <id> --by me [--days 30]
//                                               an existing account: access only, its own plan stays
//   … extend  --id <grant> --days 30 --by me    (--no-end: until revoked; access-only grants)
//   … revoke  --id <grant> --reason "…"         (--last-owner: also the last internal account)
//
// invite, account, extend and revoke only say what they would do until you
// add --confirm. Runs against DATABASE_URL; from a developer machine
// production needs SCOUT_DB_TARGET=production (db/guard.ts).
import "dotenv/config";

import { getGrant, listGrants, profilesWithoutOpenGrant } from "../../db/queries/betaGrants";
import { grantState } from "../../lib/beta/access";
import { extendGrant, grantAccess, type GrantResult, revokeAccess } from "../../services/beta/grants";

const [command] = process.argv.slice(2);
const flag = (name: string) => process.argv.includes(`--${name}`);
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value?.startsWith("--") ? undefined : value;
}
function need(name: string): string {
  const value = arg(name);
  if (!value) throw new Error(`--${name} is required.`);
  return value;
}
const days = () => (arg("days") === undefined ? null : Number(arg("days")));
const date = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "no end");

function report(result: GrantResult, done: string) {
  if (!result.ok) throw new Error(result.message);
  console.log(`${done}: grant ${result.grant.id}, ${result.grant.plan ?? "access only"}, ends ${date(result.grant.expiresAt)}.`);
  for (const warning of result.warnings) console.log(`WARNING: ${warning}`);
}

async function main() {
  const confirmed = flag("confirm");
  const preview = (what: string) => console.log(`Would ${what}. Add --confirm to do it.`);
  switch (command) {
    case "list":
      for (const g of await listGrants()) {
        console.log([g.id, g.email, grantState(g, new Date()), g.plan ?? "access only", `ends ${date(g.expiresAt)}`, `by ${g.grantedBy}`, g.revokedReason ?? ""].join("  "));
      }
      return;
    case "missing": {
      const rows = await profilesWithoutOpenGrant();
      for (const p of rows) console.log([p.id, p.plan, `created ${date(p.createdAt)}`, p.onboardingCompleted ? "onboarded" : "not onboarded"].join("  "));
      console.log(`${rows.length} profile(s) without a grant.`);
      return;
    }
    case "invite": {
      const input = { email: need("email"), starter: true, days: Number(need("days")), grantedBy: need("by"), note: arg("note") };
      if (!confirmed) return preview(`invite ${input.email} with free Starter for ${input.days} days`);
      return report(await grantAccess(input), "Invited");
    }
    case "account": {
      const input = { email: need("email"), profileId: need("profile"), starter: false, days: days(), grantedBy: need("by"), note: arg("note") };
      if (!confirmed) return preview(`give profile ${input.profileId} access, ${input.days === null ? "until revoked" : `for ${input.days} days`}; its plan stays`);
      return report(await grantAccess(input), "Granted");
    }
    case "extend": {
      const id = need("id");
      if (days() === null && !flag("no-end")) throw new Error("Give --days, or --no-end.");
      if (!confirmed) return preview(`extend grant ${id} (${(await getGrant(id))?.email ?? "not found"})`);
      return report(await extendGrant(id, { days: days(), grantedBy: need("by"), note: arg("note") }), "Extended");
    }
    case "revoke": {
      const id = need("id");
      if (!confirmed) return preview(`end access of grant ${id} (${(await getGrant(id))?.email ?? "not found"}) at once`);
      return report(await revokeAccess(id, { reason: need("reason"), allowLastOwner: flag("last-owner") }), "Revoked");
    }
    default:
      throw new Error("Use: list, missing, invite, account, extend or revoke.");
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
