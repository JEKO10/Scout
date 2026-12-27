// Day 90: deletion gaps the owner asked to close. The shared copy of a post
// goes after its longest window whatever points at it (A16); a removed post
// also goes from other people's quotes, and an author's posts are found when
// they came from a CSV file (A17); deleting an account deletes the request for
// beta access (A18). X, OpenAI and Neon Auth are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { eq, inArray, like } from "drizzle-orm";

import db from "@/db";
import { deleteExpiredCachedPosts } from "@/db/queries/cleanup";
import { removeXContent, storedXIds } from "@/db/queries/compliance";
import { saveImportedPosts } from "@/db/queries/importedPosts";
import * as s from "@/db/schema";
import { THIRD_PARTY_RETENTION_DAYS } from "@/lib/compliance/retention";
import { leadFacts, leadReading } from "@/lib/leads/intent";
import { withQuotedPost } from "@/lib/posts/quotedPost";
import { deleteAccount, resumeAccountDeletions } from "@/services/account/deleteAccount";
import { applyComplianceEvents } from "@/services/compliance/xCompliance";
import { RETENTION } from "@/services/scheduler/cleanup";
import { runScout } from "@/services/scout/runScout";

import { cleanup, newProfile, rememberXUsage, trackXUser, watch } from "./helpers/db";
import { beforeEpoch, daysBackToEpoch } from "./helpers/fixtures";
import { addQuotedPost, addTweets, ai, installMocks, nextId, x } from "./helpers/mocks";
import { outcomeOf, signInAs } from "./helpers/session";

const HOUR = 3_600_000;
/** This file's beta requests, deleted at the end whatever fails */
const DOMAIN = "@day90.example.test";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(async () => {
  await db.delete(s.betaRequestsTable).where(like(s.betaRequestsTable.email, `%${DOMAIN}`));
  await cleanup();
});
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
});

// ---- Fixtures -------------------------------------------------------------------------

const QUOTED = "Marketing cofounder is the new technical cofounder";
const OWN = "Strong take, who else hired a marketer first?";

type Quote = { postId?: string; author?: string | null; handle?: string; quotes?: string[]; content?: string; evidence?: string };

/** One post that quotes another, stored for a user as a candidate, an opportunity, a lead and a notification */
async function storedQuote(profileId: string, { postId = nextId(), author = nextId(), handle = "quoter", quotes = [], content = withQuotedPost(OWN, QUOTED), evidence = OWN.slice(0, 11) }: Quote = {}) {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const postedAt = new Date(Date.now() - 2 * HOUR);
  const post = { profileId, platform: "x" as const, platformPostId: postId, authorPlatformUserId: author, authorHandle: handle, content, postedAt };
  const url = `https://x.com/${handle}/status/${postId}`;
  const [candidate] = await db
    .insert(s.scoutCandidatesTable)
    .values({ ...post, runId: run.id, url, kind: "quote", source: "x_api", referencedPostIds: quotes, score: 80, scoredAt: new Date(), reason: `About ${QUOTED}`, suggestedAngle: "Agree" })
    .returning();
  const [opportunity] = await db
    .insert(s.opportunitiesTable)
    .values({ ...post, scoutRunId: run.id, score: 80, reason: `About ${QUOTED}`, suggestedAngle: "Agree" })
    .returning();
  const [lead] = await db
    .insert(s.leadsTable)
    .values({ ...post, postUrl: url, intent: "high", score: 90, scoreBreakdown: {} as never, evidence, reason: `They quote: ${QUOTED}`, suggestedAction: `Ask about "${QUOTED}"` })
    .returning();
  const [item] = await db
    .insert(s.automationItemsTable)
    .values({ profileId, kind: "review", eventKey: `opportunity:${opportunity.id}`, sourceModule: "Opportunities", entityType: "opportunity", entityId: opportunity.id, title: "New opportunity", body: QUOTED, href: "/opportunities" })
    .returning();
  return { postId, author, candidate, opportunity, lead, item };
}

async function cachedPost(values: Partial<typeof s.xPostsTable.$inferInsert> & { platformPostId: string; authorPlatformUserId: string }) {
  trackXUser(values.authorPlatformUserId);
  await db.insert(s.xAccountsTable).values({ platformUserId: values.authorPlatformUserId, handle: `h${values.authorPlatformUserId}` }).onConflictDoNothing();
  await db.insert(s.xPostsTable).values({ authorHandle: "a", content: OWN, url: "https://x.com/a/status/1", kind: "post", postedAt: new Date(), ...values });
}

const cached = async (id: string) => (await db.select().from(s.xPostsTable).where(eq(s.xPostsTable.platformPostId, id)))[0];
async function reread(stored: Awaited<ReturnType<typeof storedQuote>>) {
  const [candidate] = await db.select().from(s.scoutCandidatesTable).where(eq(s.scoutCandidatesTable.id, stored.candidate.id));
  const [opportunity] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, stored.opportunity.id));
  const [lead] = await db.select().from(s.leadsTable).where(eq(s.leadsTable.id, stored.lead.id));
  const [item] = await db.select().from(s.automationItemsTable).where(eq(s.automationItemsTable.id, stored.item.id));
  return { candidate, opportunity, lead, item };
}

/** Only the quoting author's words are left, everywhere, and their post still counts as stored */
async function assertQuoteGone(stored: Awaited<ReturnType<typeof storedQuote>>, message: string) {
  const now = await reread(stored);
  for (const row of [now.candidate, now.opportunity, now.lead]) {
    assert.equal(row.content, OWN, message);
    assert.equal(row.contentRemovedAt, null, "the quoting post itself wasn't removed");
  }
  assert.ok(!JSON.stringify(now).includes(QUOTED), `${message}: no copy left in any field`);
  assert.equal(now.item.body, null);
  return now;
}

// ---- A16: the shared copy -----------------------------------------------------------------

test("A16: past the longest window the shared copy goes, whatever still points at it; inside it the exceptions hold", async () => {
  const author = nextId();
  const p = await newProfile();
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId: p.id, status: "completed" }).returning();
  const days = daysBackToEpoch();
  const maxDays = days + 10;
  const [inside, past] = [beforeEpoch(5), beforeEpoch(20)];
  const ids = { insideLinked: nextId(), insideWaiting: nextId(), pastLinked: nextId(), pastWaiting: nextId() };
  for (const [name, id] of Object.entries(ids)) {
    const postedAt = name.startsWith("inside") ? inside : past;
    await cachedPost({ platformPostId: id, authorPlatformUserId: author, postedAt });
    if (name.endsWith("Linked")) await db.insert(s.opportunitiesTable).values({ scoutRunId: run.id, profileId: p.id, platform: "x", platformPostId: id, content: "x", postedAt });
    else await db.insert(s.scoutCandidatesTable).values({ runId: run.id, profileId: p.id, platform: "x", platformPostId: id, authorHandle: "a", content: "x", url: "u", kind: "post", postedAt, source: "x_api" });
  }
  await deleteExpiredCachedPosts(days, maxDays, 1000);
  const left = (await db.select().from(s.xPostsTable).where(eq(s.xPostsTable.authorPlatformUserId, author))).map((row) => row.platformPostId);
  assert.deepEqual(left.sort(), [ids.insideLinked, ids.insideWaiting].sort());
  // The user's own records stay: only the shared copy went
  assert.equal((await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.platformPostId, ids.pastLinked))).length, 1);
  // The real windows: as long as the opportunity's text, never shorter than the usual one
  assert.equal(RETENTION.cachedPostMaxDays, THIRD_PARTY_RETENTION_DAYS.opportunities);
  assert.ok(RETENTION.cachedPostMaxDays > RETENTION.cachedPostDays);
});

// ---- A17: quotes ----------------------------------------------------------------------------

test("A17: a scan stores which post was quoted, and removing that post takes its words from every user's copy", async () => {
  const author = nextId();
  trackXUser(author);
  const quoted = addQuotedPost(QUOTED);
  const [quote] = addTweets(author, 1, { quoting: quoted });
  const [a, b] = [await newProfile(), await newProfile()];
  for (const p of [a, b]) {
    await watch(p.id, [author]);
    assert.equal((await runScout(p.id)).status, "completed");
  }
  const copies = () => db.select().from(s.scoutCandidatesTable).where(eq(s.scoutCandidatesTable.platformPostId, quote));
  for (const row of await copies()) {
    assert.deepEqual(row.referencedPostIds, [quoted]);
    assert.match(row.content, /Marketing cofounder/);
  }
  const counts = await removeXContent({ postIds: [quoted] }, "deleted");
  assert.equal(counts.quotes, 1, "one post quoted it");
  assert.equal((await copies()).length, 2);
  for (const row of await copies()) {
    assert.ok(!row.content.includes(QUOTED) && row.content.includes(quote), "the author's own words stay");
    assert.equal(row.contentRemovedAt, null);
  }
  const shared = await cached(quote);
  assert.equal(shared.quotedContent, null);
  assert.ok(shared.content.includes(quote));
  assert.equal((await removeXContent({ postIds: [quoted] }, "deleted")).quotes, 0, "the same request again changes nothing");
});

test("A17: the quote is found after the shared copy is gone, in the opportunity, the lead and the notification too", async () => {
  const [a, b] = [await newProfile(), await newProfile()];
  const quoted = nextId();
  const postId = nextId();
  const mine = await storedQuote(a.id, { postId, quotes: [quoted] });
  const theirs = await storedQuote(b.id, { postId, quotes: [quoted], evidence: QUOTED.slice(0, 19) });
  const other = await storedQuote(a.id, { quotes: [nextId()] });
  assert.equal(await cached(postId), undefined);

  assert.equal((await removeXContent({ postIds: [quoted] }, "request")).quotes, 1);
  const { lead } = await assertQuoteGone(mine, "mine");
  assert.equal(lead.evidence, OWN.slice(0, 11), "the author's own words still show the need");
  const { lead: emptied } = await assertQuoteGone(theirs, "another user's");
  assert.equal(emptied.evidence, "", "words copied from the quoted post go");
  // The card shows no empty quotation marks and no empty line
  assert.ok(!leadFacts(emptied, new Date()).some((fact) => fact.includes('""')));
  assert.ok(!leadReading(emptied, new Date()).read.includes(""));
  assert.ok((await reread(other)).opportunity.content.includes(QUOTED), "a quote of another post stays");
});

test("A17: candidates from before Day 90 are found while the shared copy is still there", async () => {
  const p = await newProfile();
  const quoted = nextId();
  const old = await storedQuote(p.id, { quotes: [] });
  await cachedPost({ platformPostId: old.postId, authorPlatformUserId: old.author!, kind: "quote", referencedPostIds: [quoted], quotedContent: QUOTED });
  await removeXContent({ postIds: [quoted] }, "deleted");
  await assertQuoteGone(old, "found through the shared copy");
  assert.equal((await cached(old.postId)).quotedContent, null);
});

test("A17: removing an author takes their words from quotes of the posts Scout has of them; Scout's own expiry doesn't", async () => {
  const p = await newProfile();
  const author = nextId();
  const theirPost = nextId();
  await cachedPost({ platformPostId: theirPost, authorPlatformUserId: author, content: QUOTED });
  const quote = await storedQuote(p.id, { quotes: [theirPost] });
  await removeXContent({ postIds: [theirPost] }, "retention");
  assert.ok((await reread(quote)).opportunity.content.includes(QUOTED), "expired in Scout, still on X");
  await cachedPost({ platformPostId: theirPost, authorPlatformUserId: author, content: QUOTED });
  await removeXContent({ authorIds: [author] }, "suspended");
  await assertQuoteGone(quote, "author removed");
});

test("A17: X is asked about quoted posts too, only while their words are stored, and its answer removes them", async () => {
  const p = await newProfile();
  const [quotedHere, quotedInCache, repliedTo] = [nextId(), nextId(), nextId()];
  const quote = await storedQuote(p.id, { quotes: [quotedHere] });
  await storedQuote(p.id, { quotes: [repliedTo], content: OWN });
  const cachedQuote = nextId();
  await cachedPost({ platformPostId: cachedQuote, authorPlatformUserId: nextId(), kind: "quote", referencedPostIds: [quotedInCache], quotedContent: QUOTED });
  const asked = async () => new Set(await storedXIds("tweets", 200_000));
  const first = await asked();
  assert.ok(first.has(quotedHere) && first.has(quotedInCache));
  assert.ok(!first.has(repliedTo), "nothing of that post is stored");

  const results = await applyComplianceEvents("tweets", [{ id: quotedHere, action: "delete", reason: "deleted" }, { id: quotedInCache, action: "rehydrate" }]);
  assert.equal(results.removedRows, 2, "one quote each");
  await assertQuoteGone(quote, "X said it was deleted");
  const second = await asked();
  assert.ok(!second.has(quotedHere) && !second.has(quotedInCache));

  // A lead outlives the candidate's text, and an opportunity can be the only copy left: still asked about
  for (const kept of ["lead", "opportunity"] as const) {
    const quoted = nextId();
    const late = await storedQuote(p.id, { quotes: [quoted] });
    await db.update(s.scoutCandidatesTable).set({ content: "", contentRemovedAt: new Date(), contentRemovedReason: "retention" }).where(eq(s.scoutCandidatesTable.id, late.candidate.id));
    if (kept === "lead") await db.update(s.opportunitiesTable).set({ content: "" }).where(eq(s.opportunitiesTable.id, late.opportunity.id));
    else await db.update(s.leadsTable).set({ content: "" }).where(eq(s.leadsTable.id, late.lead.id));
    assert.ok((await asked()).has(quoted), kept);
  }
});

// ---- A17: CSV imports ------------------------------------------------------------------------

test("A17: removing an author finds their imported posts, and what a scan made of them, by any handle Scout knows", async () => {
  const [a, b] = [await newProfile(), await newProfile()];
  const author = nextId();
  await watch(a.id, [author]); // stored as h<ID>
  const handle = `H${author}`; // the export may write it differently
  const imported = (authorHandle: string, platformPostId = nextId()) => ({
    platform: "x" as const, platformPostId, authorPlatformUserId: null, authorHandle, content: QUOTED, url: "https://x.com/i/status/1", postedAt: new Date(), kind: "post" as const,
  });
  const theirs = imported(handle);
  await saveImportedPosts(a.id, [theirs, imported("someoneelse")]);
  await saveImportedPosts(b.id, [theirs]);
  const scanned = await storedQuote(b.id, { author: null, handle, content: QUOTED });
  // The same handle with another known author isn't theirs
  const reused = await storedQuote(b.id, { handle });
  const quote = await storedQuote(b.id, { quotes: [theirs.platformPostId] });

  const counts = await removeXContent({ authorIds: [author] }, "request");
  assert.equal(counts.imported, 2, "both users' imports");
  const left = await db.select().from(s.importedPostsTable).where(inArray(s.importedPostsTable.profileId, [a.id, b.id]));
  assert.deepEqual(left.map((row) => row.authorHandle), ["someoneelse"]);
  const after = await reread(scanned);
  for (const row of [after.candidate, after.opportunity, after.lead]) assert.equal(row.contentRemovedReason, "request");
  assert.equal((await reread(reused)).opportunity.contentRemovedAt, null);
  await assertQuoteGone(quote, "a quote of an imported post");
});

// ---- A18: the request for beta access ---------------------------------------------------------

const address = (name: string) => `${name}-${randomUUID().slice(0, 8)}${DOMAIN}`;
const request = async (email: string) => {
  await db.insert(s.betaRequestsTable).values({ email, xHandle: "someone", useCase: "Replies" });
  return email;
};
const requested = async (email: string) => (await db.select().from(s.betaRequestsTable).where(eq(s.betaRequestsTable.email, email))).length;

/** A user whose invitation was claimed with this address */
async function invited(email: string) {
  const p = await newProfile();
  await db.update(s.betaGrantsTable).set({ email }).where(eq(s.betaGrantsTable.userId, p.userId));
  return p;
}

test("A18: deleting an account deletes the beta requests of the invitation's and the sign-in's address, and no other", async () => {
  const [invitation, signIn, stranger] = [await request(address("invited")), await request(address("signin")), await request(address("stranger"))];
  const p = await invited(invitation);
  // Written differently at sign-in: the same address
  const result = await deleteAccount(p, { deleteLogin: async () => true, verifiedEmail: ` ${signIn.toUpperCase()}` });
  assert.deepEqual(result, { ok: true, status: "completed" });
  assert.deepEqual([await requested(invitation), await requested(signIn), await requested(stranger)], [0, 0, 1]);
});

test("A18: a retry of the sign-in step still deletes the request, and the scheduler's resume does it from the invitation", async () => {
  const late = address("late");
  const p = await newProfile();
  assert.equal((await deleteAccount(p, { deleteLogin: async () => false, verifiedEmail: late })).ok, false);
  await request(late);
  assert.equal((await deleteAccount(p, { deleteLogin: async () => true, verifiedEmail: late })).ok, true);
  assert.equal(await requested(late), 0);

  const email = await request(address("resumed"));
  const abandoned = await invited(email);
  await db.insert(s.accountDeletionsTable).values({ userId: abandoned.userId, profileId: abandoned.id, status: "in_progress", createdAt: new Date(Date.now() - HOUR), updatedAt: new Date(Date.now() - HOUR) });
  await resumeAccountDeletions();
  assert.equal((await db.select().from(s.profilesTable).where(eq(s.profilesTable.id, abandoned.id))).length, 0);
  assert.equal(await requested(email), 0);
});

test("A18: the real action uses the sign-in's address only when it's verified", async () => {
  const { deleteAccountAction } = await import("@/actions/account");
  for (const emailVerified of [false, true]) {
    const p = await newProfile();
    const email = await request(address(emailVerified ? "verified" : "unverified"));
    signInAs({ id: p.userId, email, emailVerified });
    const outcome = await outcomeOf(() => deleteAccountAction("DELETE"));
    assert.ok("value" in outcome && (outcome.value as { dataDeleted: boolean }).dataDeleted);
    assert.equal(await requested(email), emailVerified ? 0 : 1, "someone else's address can't be used to delete their request");
  }
});
