-- Rollback for 20261206185224_agent_tasks (Day 54 Agent Execution 1.0).
-- Drops the task records only: each row is an audit/idempotency record of a
-- task the user approved, with pointers and Scout's own short briefs. Drafts
-- that Prepare Content created stay in content_drafts (they're the user's);
-- no other table refers to agent_tasks.
-- Run manually. It also deletes this migration's row, so a later migrate applies it again.
BEGIN;
DROP TABLE IF EXISTS "agent_tasks";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261206185224_agent_tasks';
COMMIT;
