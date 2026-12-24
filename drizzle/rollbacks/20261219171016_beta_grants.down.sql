-- Rollback for 20261219171016_beta_grants (Day 65 Private Beta Access).
-- Drops the invitations and access grants. Nothing else refers to them and
-- no other table was changed.
--
-- Release dependency (both directions):
--   Deploy: apply this migration, then give every existing account a grant
--   (scripts/ops/beta-grants.ts), BEFORE deploying the Day 65 code. That code
--   lets nobody in without a grant, and nobody at all without this table.
--   Roll back: redeploy the pre-65 code FIRST, then run this file. Pre-65
--   code has no invitation check: keep sign-up closed in Neon Auth.
-- Run manually. It also deletes this migration's row, so a later migrate applies it again.
BEGIN;
DROP TABLE IF EXISTS "beta_grants";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261219171016_beta_grants';
COMMIT;
