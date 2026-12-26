-- Rollback for 20261226232430_performance_indexes (Day 86 performance pass).
-- Drops two indexes. No data, column or constraint was changed.
--
-- Release dependency:
--   Deploy: none. The code works the same with or without them, only slower,
--   so the order of this migration and the deploy doesn't matter. Creating
--   them blocks writes to the two tables while it runs.
--   Roll back: any time, whatever code is running.
-- Run manually. It also deletes this migration's row, so a later migrate applies it again.
BEGIN;
DROP INDEX IF EXISTS "leads_candidateId_index";
DROP INDEX IF EXISTS "scout_candidates_rejected_posted_at_index";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261226232430_performance_indexes';
COMMIT;
