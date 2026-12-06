-- Rollback for 20261129125723_autopilot (Day 52 Autopilot 1.0).
-- Drops the plans table only: plans are pointers to existing Scout records
-- and the user's own skip/done marks; no other table refers to them, and
-- the records they point at (leads, conversations, drafts) are untouched.
-- Run manually, then delete this migration's row from drizzle.__drizzle_migrations.
DROP TABLE IF EXISTS "autopilot_plans";
