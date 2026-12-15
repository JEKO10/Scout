-- Local test database: synthetic "pre-existing" records (a profile that isn't
-- a test- profile, with its own data), the local stand-in for the legacy data
-- on the Neon test branch. The test suite must never change them: compare
-- tests/tools/local-fingerprint.sql before and after a run.
-- Idempotent (fixed ids). Never run against a hosted database: localhost only.
-- Nothing here is eligible for a global worker (no automatic scans or
-- preparation, no X connection, no pending jobs), so the tests' safety check
-- (tests/helpers/db.ts assertNoForeignWork) accepts it.
begin;

insert into profiles (id, "userId", "displayName", "onboardingCompleted", "autoScanEnabled", "autoPrepareEnabled", "createdAt", "updatedAt")
values ('00000000-0000-4000-8000-00000000c001', 'local-canary', 'Canary', true, false, false, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')
on conflict do nothing;

insert into scout_runs (id, "profileId", status, "completedAt", "createdAt", "updatedAt")
values ('00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c001', 'completed', '2026-11-02T10:00:00Z', '2026-11-02T09:59:00Z', '2026-11-02T10:00:00Z')
on conflict do nothing;

insert into opportunities (id, "scoutRunId", "profileId", platform, "platformPostId", "postUrl", "authorHandle", content, score, "scoreBreakdown", reason, topic, status, "postedAt", "createdAt", "updatedAt")
values
  ('00000000-0000-4000-8000-00000000c003', '00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c001', 'x', 'canary-post-1', 'https://x.com/canary/status/1', 'canary', 'Canary conversation, still new', 85,
   '{"relevance":20,"goalAlignment":15,"expertiseFit":15,"freshness":15,"audienceValue":8,"novelty":12}', 'Canary reason', 'Canary topic', 'new', '2026-11-02T09:00:00Z', '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z'),
  ('00000000-0000-4000-8000-00000000c004', '00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c001', 'x', 'canary-post-2', 'https://x.com/canary/status/2', 'canary', 'Canary conversation, replied', 72,
   null, 'Canary reason', null, 'replied', '2026-11-02T08:00:00Z', '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z')
on conflict do nothing;

insert into watchlist_accounts (id, "profileId", platform, "platformUserId", handle, "isActive", "createdAt", "updatedAt")
values ('00000000-0000-4000-8000-00000000c005', '00000000-0000-4000-8000-00000000c001', 'x', 'canary-user-1', 'canary', true, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')
on conflict do nothing;

insert into content_drafts (id, "profileId", title, goal, format, tone, length, posts, origin, "createdAt", "updatedAt")
values ('00000000-0000-4000-8000-00000000c006', '00000000-0000-4000-8000-00000000c001', 'Canary draft', 'build_authority', 'post', 'conversational', 'medium', '{"Canary draft text"}', 'scout', '2026-11-03T10:00:00Z', '2026-11-03T10:00:00Z')
on conflict do nothing;

insert into daily_briefings ("profileId", day, items, "createdAt", "updatedAt")
values ('00000000-0000-4000-8000-00000000c001', '2026-11-02', '[{"key":"opportunity:00000000-0000-4000-8000-00000000c003","type":"conversation"}]', '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z')
on conflict do nothing;

-- Global rows from an old day: counters and an anonymous event
insert into x_api_usage (day, requests, "updatedAt") values ('2026-01-01', 7, '2026-01-01T23:00:00Z') on conflict do nothing;
insert into analytics_events (id, name, "createdAt") values ('00000000-0000-4000-8000-00000000c007', 'canary_event', '2026-01-01T12:00:00Z') on conflict do nothing;

commit;
