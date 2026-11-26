-- Rollback for drizzle/20261125230312_cost_concurrency_hardening.
-- Run ONLY after the previous release (4fedfe8) is serving again: the new code reads these tables.
-- Old code never reads the new columns; the USD columns were kept in step, so nothing is lost.
BEGIN;
DROP TABLE IF EXISTS "ai_generation_leases";
DROP TABLE IF EXISTS "api_spend_months";
DROP TABLE IF EXISTS "ai_daily_spend";
ALTER TABLE "ai_usage" DROP COLUMN IF EXISTS "costMicros";
ALTER TABLE "inbox_auto_budgets" DROP COLUMN IF EXISTS "committedMicros";
ALTER TABLE "x_publish_budgets" DROP COLUMN IF EXISTS "committedMicros";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261125230312_cost_concurrency_hardening';
COMMIT;
