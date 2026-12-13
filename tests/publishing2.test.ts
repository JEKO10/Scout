// Day 45 publishing hardening: no approvals while publishing is off, Publish
// now idempotent under double clicks, a timeout never retried blindly, a
// scheduled post only for the account it was scheduled for, nonexistent DST
// times refused, regeneration cancels an approval, an outcome Scout couldn't
// check stays counted, and only explicit user actions or the scheduler
// publish. X is mocked: nothing is ever published for real.
import "./setup/env";

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getPublication, publishSpend } from "@/db/queries/publications";
import * as s from "@/db/schema";
import { windowStart } from "@/lib/billing/windows";
import { createXOAuthStart } from "@/lib/x/oauth";
import { regenerateDraft } from "@/services/content/studio";
import { handleXOAuthCallback } from "@/services/x/oauthConnection";
import { approveForPublishing, publishPublication, runPublishing, schedulePublication, toPublicationCard } from "@/services/x/publishing";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { installMocks, nextId, x } from "./helpers/mocks";

const MIN = 60_000;

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  process.env.X_OAUTH_ENABLED = "true";
  process.env.X_PUBLISHING_ENABLED = "true";
  delete process.env.X_PUBLISHING_PAUSED;
  x.publish.outcomes.length = 0;
  x.publish.requests.length = 0;
});

async function xUser(plan: s.Profile["plan"] = "pro") {
  const userId = nextId();
  const handle = `q${userId.slice(-8)}`;
  x.users.set(handle.toLowerCase(), userId);
  const p = await newProfile();
  await db.update(s.profilesTable).set({ plan, xHandle: handle, onboardingCompleted: true }).where(eq(s.profilesTable.id, p.id));
  return { profile: await getProfile(p.id), userId };
}

async function publisher(plan: s.Profile["plan"] = "pro") {
  const user = await xUser(plan);
  const { url, cookie } = createXOAuthStart(user.profile.id, Date.now(), { publish: true });
  const result = await handleXOAuthCallback(user.profile, { state: new URL(url).searchParams.get("state"), code: `user:${user.userId}:write`, error: null, cookie });
  assert.equal(result.status, "publishing_enabled");
  return { ...user, profile: await getProfile(user.profile.id) };
}

async function draft(profileId: string, text = `Ship the smallest useful thing first. (${nextId().slice(-6)})`) {
  const [row] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId, title: "D", goal: "build_authority", format: "post", tone: "conversational", length: "short", posts: [text], origin: "studio" })
    .returning();
  return row;
}

async function approved(profile: s.Profile) {
  const d = await draft(profile.id);
  const result = await approveForPublishing(profile, d.id);
  assert.ok(result.ok, !result.ok ? result.message : "");
  return { draft: d, publication: result.publication };
}

test("publishing off: nothing can even be approved for it (an old approval can't go out the day it's switched on)", async () => {
  const { profile } = await publisher();
  const d = await draft(profile.id);
  process.env.X_PUBLISHING_ENABLED = "false";
  const refused = await approveForPublishing(profile, d.id);
  assert.equal(refused.ok, false);
  assert.equal((await db.select().from(s.xPublicationsTable).where(eq(s.xPublicationsTable.profileId, profile.id))).length, 0);
  assert.equal(x.publish.requests.length, 0);
});

test("Publish now: double clicks and repeats send one post; a repeat after success sends nothing", async () => {
  const { profile } = await publisher();
  const { publication } = await approved(profile);
  const results = await Promise.all([publishPublication(profile, publication.id), publishPublication(profile, publication.id), publishPublication(profile, publication.id)]);
  // Exactly one click publishes; the others are refused while it runs or (a fast database) see it already published
  assert.equal(results.filter((r) => r.ok && r.message === "Published on X.").length, 1);
  assert.ok(results.every((r) => r.message === "Published on X." || r.message === "Already published." || !r.ok));
  assert.equal(x.publish.requests.length, 1);
  const again = await publishPublication(profile, publication.id);
  assert.ok(again.ok && again.message === "Already published.");
  assert.equal(x.publish.requests.length, 1);
  const month = windowStart("month", new Date());
  assert.ok(Math.abs((await publishSpend(profile.id, month)) - 0.015) < 1e-9, "charged once");
});

test("a timeout after X received the post: 'checking', never sent again, then confirmed from the timeline", async () => {
  const { profile } = await publisher();
  const { publication } = await approved(profile);
  x.publish.outcomes.push("timeout");
  const first = await publishPublication(profile, publication.id);
  assert.equal(first.ok, false, "not claimed as published");
  assert.equal((await getPublication(profile.id, publication.id))!.status, "unknown");
  assert.equal((await publishPublication(profile, publication.id)).ok, false);
  await runPublishing({ now: new Date(Date.now() + 2 * MIN) });
  const stored = (await getPublication(profile.id, publication.id))!;
  assert.equal(stored.status, "published");
  assert.equal(x.publish.requests.length, 1);
});

test("X couldn't be checked at all: failed, but the money stays counted (it may be live)", async () => {
  const { profile } = await publisher();
  const { publication } = await approved(profile);
  x.publish.outcomes.push("lost");
  await publishPublication(profile, publication.id);
  // The connection disappears without the usual cancel (e.g. deleted at X's side)
  await db.delete(s.xConnectionsTable).where(eq(s.xConnectionsTable.profileId, profile.id));
  for (let i = 1; i <= 3; i++) await runPublishing({ now: new Date(Date.now() + (i * 3 + 1) * MIN) });
  const stored = (await getPublication(profile.id, publication.id))!;
  assert.equal(stored.status, "failed");
  assert.match(stored.error ?? "", /Check your X profile/);
  assert.ok(Math.abs((await publishSpend(profile.id, windowStart("month", new Date()))) - 0.015) < 1e-9, "not refunded");
  assert.equal(x.publish.requests.length, 1);
});

test("scheduling binds the X account; an unbound scheduled post is cancelled, not published", async () => {
  const { profile, userId } = await publisher();
  const { publication } = await approved(profile);
  await db.update(s.xPublicationsTable).set({ xUserId: null }).where(eq(s.xPublicationsTable.id, publication.id));
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const scheduled = await schedulePublication(profile, publication.id, { date: day, time: "10:00", timeZone: "UTC" });
  assert.ok(scheduled.ok);
  assert.equal((await getPublication(profile.id, publication.id))!.xUserId, userId, "bound when the user scheduled it");

  await db.update(s.xPublicationsTable).set({ xUserId: null }).where(eq(s.xPublicationsTable.id, publication.id));
  await runPublishing({ now: new Date(scheduled.scheduledAt.getTime() + MIN) });
  assert.equal((await getPublication(profile.id, publication.id))!.status, "cancelled");
  assert.equal(x.publish.requests.length, 0);
});

test("DST: a local time that doesn't exist is refused; times across the change use the right offset", async () => {
  const { profile } = await publisher();
  const { publication } = await approved(profile);
  const now = new Date("2027-03-20T12:00:00Z");
  const gap = await schedulePublication(profile, publication.id, { date: "2027-03-28", time: "02:30", timeZone: "Europe/Belgrade" }, now);
  assert.equal(gap.ok, false);
  assert.match(!gap.ok ? gap.message : "", /doesn't exist/);
  const after = await schedulePublication(profile, publication.id, { date: "2027-03-28", time: "09:00", timeZone: "Europe/Belgrade" }, now);
  assert.ok(after.ok && after.scheduledAt.toISOString() === "2027-03-28T07:00:00.000Z", "summer time: UTC+2");
  const invalid = await schedulePublication(profile, publication.id, { date: "2027-02-30", time: "09:00", timeZone: "Europe/Belgrade" }, now);
  assert.equal(invalid.ok, false);
});

test("regenerating in Content Studio cancels the approval: the new text needs approving", async () => {
  const { profile } = await publisher();
  const { draft: d, publication } = await approved(profile);
  const regenerated = await regenerateDraft(profile, d.id);
  assert.ok(regenerated.ok, !regenerated.ok ? regenerated.message : "");
  const stored = (await getPublication(profile.id, publication.id))!;
  assert.equal(stored.status, "cancelled");
  assert.equal((await publishPublication(profile, publication.id)).ok, false);
  assert.equal(x.publish.requests.length, 0);
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(path) ? [path] : [];
  });
}

test("only a user's click or the scheduler publishes; approvals only from explicit approval paths", () => {
  const root = join(__dirname, "..");
  const files = ["app", "actions", "services", "lib", "components"].flatMap((d) => sourceFiles(join(root, d)));
  const rel = (f: string) => f.slice(root.length + 1).replace(/\\/g, "/");
  const publishers = files.filter((f) => /\bpublishPublication\(/.test(readFileSync(f, "utf8"))).map(rel).sort();
  assert.deepEqual(publishers, ["actions/publishing.ts", "services/x/publishing.ts"]);
  const approvers = files.filter((f) => /\bapproveForPublishing\(/.test(readFileSync(f, "utf8"))).map(rel).sort();
  assert.deepEqual(approvers, ["actions/publishing.ts", "services/inbox/inbox.ts", "services/x/publishing.ts"]);
  // The Inbox approves only inside its "approve" action, after the user clicked it
  const inbox = readFileSync(join(root, "services", "inbox", "inbox.ts"), "utf8");
  assert.equal(inbox.match(/approveForPublishing\(/g)?.length, 1);
  // Replies to other people are never published through the API
  const client = readFileSync(join(root, "lib", "x", "client.ts"), "utf8");
  assert.doesNotMatch(client, /in_reply_to_tweet_id/);
});

test("what the browser gets for a publication carries no token or account secret", async () => {
  const { profile } = await publisher();
  const { publication } = await approved(profile);
  const card = toPublicationCard((await getPublication(profile.id, publication.id))!, { canPublish: true, planAllows: true }, "UTC");
  assert.doesNotMatch(JSON.stringify(card), /token|secret|bearer|refresh/i);
});
