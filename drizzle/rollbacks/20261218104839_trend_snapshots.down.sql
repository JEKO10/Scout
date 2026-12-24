-- Rollback for 20261218104839_trend_snapshots (Day 62.5 Historical Intelligence & Metrics Tracking).
-- Drops the daily trend aggregates (counts only, no post IDs, authors or text;
-- nothing else refers to them) and the two metric read times. Metrics
-- themselves stay.
--
-- Release dependency (both directions):
--   Deploy: apply this migration successfully BEFORE deploying the Day 62.5
--   code. That code writes x_posts."metricsFetchedAt" on every shared X fetch
--   and has no fallback there (trend snapshots do fall back), so shared
--   fetches would fail against a database without the column.
--   Roll back: redeploy the pre-62.5 code FIRST, then run this file. Pre-62.5
--   code uses x_posts."fetchedAt" as a lower bound, as before.
-- Run manually. It also deletes this migration's row, so a later migrate applies it again.
BEGIN;
DROP TABLE IF EXISTS "trend_snapshots";
ALTER TABLE "x_posts" DROP COLUMN IF EXISTS "metricsFetchedAt";
ALTER TABLE "peer_post_stats" DROP COLUMN IF EXISTS "metricsFetchedAt";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261218104839_trend_snapshots';
COMMIT;
