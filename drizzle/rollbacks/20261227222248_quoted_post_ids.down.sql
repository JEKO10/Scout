-- Rollback for 20261227222248_quoted_post_ids (Day 90 deletion gaps).
-- Drops the IDs of the posts a scanned post replies to or quotes. No text is
-- lost and no other table was changed. The shared copy (x_posts) keeps its own
-- list, but the one dropped here can't be rebuilt once that copy is gone.
--
-- Release dependency:
--   Deploy: apply it BEFORE the Day 90 code, which reads and writes the column
--   on every scan. The code before Day 90 works with it (it has a default).
--   Roll back: put the earlier code back first, then run this file. Removing a
--   post then no longer finds its words where someone quoted it.
-- Run manually. It also deletes this migration's row, so a later migrate applies it again.
BEGIN;
ALTER TABLE "scout_candidates" DROP COLUMN IF EXISTS "referencedPostIds";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261227222248_quoted_post_ids';
COMMIT;
