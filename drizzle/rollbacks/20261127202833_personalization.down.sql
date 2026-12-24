-- Rollback for 20261127202833_personalization (Day 50). Drops the
-- personalization switch, the periods it was off, and the list of learned
-- conclusions the user removed.
-- Learned preferences themselves are recomputed from existing records, so
-- nothing else is lost. Run only after the code that uses these columns is
-- no longer deployed.
BEGIN;
ALTER TABLE "profiles" DROP COLUMN IF EXISTS "learningPauses";
ALTER TABLE "profiles" DROP COLUMN IF EXISTS "learnedRejectedKeys";
ALTER TABLE "profiles" DROP COLUMN IF EXISTS "personalizationEnabled";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261127202833_personalization';
COMMIT;
