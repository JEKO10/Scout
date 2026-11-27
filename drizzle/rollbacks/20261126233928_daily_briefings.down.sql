-- Rollback for 20261126233928_daily_briefings (Day 49). Drops the per-day
-- record of which Home items were "today's priorities" (no user content is
-- stored there; decisions stay in inbox_decisions). Run only after the code
-- that uses it is no longer deployed.
DROP TABLE IF EXISTS "daily_briefings";
