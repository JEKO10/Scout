// Day 42 cost safety: reading a user's own posts from X (up to $0.51) happens
// at most once per profile per day, whatever handle is typed, and onboarding
// pays only for an account the user connected when X sign-in is available.
// X is mocked; the database is the isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import * as s from "@/db/schema";
import { SYNC_COOLDOWN_MS, syncXAccount } from "@/services/x/syncAccount";

import { cleanup, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { addTweets, installMocks, nextId, x } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);

function xAccount(handle: string): string {
  const id = nextId();
  x.users.set(handle.toLowerCase(), id);
  trackXUser(id);
  addTweets(id, 25);
  return id;
}

const setHandle = (profileId: string, handle: string) =>
  db.update(s.profilesTable).set({ xHandle: handle }).where(eq(s.profilesTable.id, profileId));

test("one paid sync per profile per day, even with another handle", async () => {
  const profile = await newProfile();
  const first = `cost_a_${nextId().slice(-6)}`;
  const second = `cost_b_${nextId().slice(-6)}`;
  xAccount(first);
  xAccount(second);
  await setHandle(profile.id, first);

  const now = new Date();
  const synced = await syncXAccount(profile.id, now);
  assert.equal(synced.status, "synced");

  const calls = x.calls.length;
  const again = await syncXAccount(profile.id, new Date(now.getTime() + 60_000));
  assert.equal(again.status, "cooldown");
  assert.equal(x.calls.length, calls, "nothing sent to X while cooling down");

  await setHandle(profile.id, second);
  const other = await syncXAccount(profile.id, new Date(now.getTime() + 3_600_000));
  assert.equal(other.status, "cooldown", "retyping a handle doesn't buy another read");
  assert.equal(x.calls.length, calls);
  if (other.status === "cooldown") assert.ok(other.nextAt.getTime() > now.getTime() + SYNC_COOLDOWN_MS - 5_000);

  const tomorrow = await syncXAccount(profile.id, new Date(Date.now() + SYNC_COOLDOWN_MS + 60_000));
  assert.equal(tomorrow.status, "synced", "allowed again after a day");
});

test("two requests at once: only one pays for the 100-post read", async () => {
  const profile = await newProfile();
  const handle = `cost_r_${nextId().slice(-6)}`;
  const id = xAccount(handle);
  await setHandle(profile.id, handle);
  const before = x.calls.filter((path) => path === `/2/users/${id}/tweets`).length;
  const results = await Promise.all([syncXAccount(profile.id), syncXAccount(profile.id), syncXAccount(profile.id)]);
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((st) => st === "synced").length, 1, statuses.join(","));
  assert.equal(statuses.filter((st) => st === "cooldown").length, 2);
  assert.equal(x.calls.filter((path) => path === `/2/users/${id}/tweets`).length - before, 1, "one timeline read");
});

test("a failed post read gives the claim back", async () => {
  const profile = await newProfile();
  const handle = `cost_f_${nextId().slice(-6)}`;
  const id = xAccount(handle);
  await setHandle(profile.id, handle);
  x.failures.set(id, ["400"]);
  await assert.rejects(syncXAccount(profile.id));
  assert.equal((await syncXAccount(profile.id)).status, "synced", "the failed attempt didn't start the cooldown");
});

test("with X sign-in on, an unconnected handle is refused before any X request", async () => {
  const profile = await newProfile();
  await setHandle(profile.id, `cost_v_${nextId().slice(-6)}`);
  const calls = x.calls.length;
  process.env.X_OAUTH_ENABLED = "true";
  try {
    assert.equal((await syncXAccount(profile.id)).status, "not_verified");
  } finally {
    process.env.X_OAUTH_ENABLED = "false";
  }
  assert.equal(x.calls.length, calls);
});

test("a failed lookup doesn't start the cooldown", async () => {
  const profile = await newProfile();
  await setHandle(profile.id, `nobody_${nextId().slice(-6)}`);
  assert.equal((await syncXAccount(profile.id)).status, "not_found");
  const real = `cost_c_${nextId().slice(-6)}`;
  xAccount(real);
  await setHandle(profile.id, real);
  assert.equal((await syncXAccount(profile.id)).status, "synced");
});

test("onboarding: with X sign-in available, only the connected account is read", () => {
  const action = readFileSync(join(process.cwd(), "actions/onboarding.ts"), "utf8");
  const start = action.indexOf("export async function connectXHandleAction");
  const body = action.slice(start, action.indexOf("export async function", start + 10));
  const gate = body.indexOf("isXOAuthEnabled()");
  assert.ok(gate > 0, "ownership gate present");
  assert.ok(gate < body.indexOf("updateProfileXHandle"), "checked before saving the handle");
  assert.ok(gate < body.indexOf("syncXAccount("), "checked before any X read");
  assert.match(body, /connection\.handle\.toLowerCase\(\) === handle\.data\.toLowerCase\(\)/);
  assert.match(body, /result\.status === "cooldown"/);

  const step = readFileSync(join(process.cwd(), "components/onboarding/ConnectXStep.tsx"), "utf8");
  assert.match(step, /\(!oauth\.available \|\| oauth\.connectedHandle\) && \(/, "no handle form until connected");
  assert.match(step, /Start from scratch/, "starting without X stays possible");
  assert.match(step, /Import CSV/, "free CSV import stays possible");
});
