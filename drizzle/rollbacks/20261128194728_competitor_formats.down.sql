-- Rollback for 20261128194728_competitor_formats (Day 51). Drops the content
-- formats Scout derived from competitor posts. Nothing else depends on it:
-- formats are recomputed from cached posts when the column exists again.
-- Run only after the code that uses this column is no longer deployed.
BEGIN;
ALTER TABLE "peer_post_stats" DROP COLUMN IF EXISTS "formats";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261128194728_competitor_formats';
COMMIT;
