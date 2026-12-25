-- Rollback for 20261225121454_x_handle_cache (Day 72 API cost audit).
-- Drops the shared cache of X handle lookups (public profile data, at most a
-- day old). Nothing else refers to it and no other table was changed.
--
-- Release dependency:
--   Deploy: the Day 72 code works without this table. Cleanup and content
--   removal skip it (cleanup logs that only while the switch is on). Apply it
--   before SHARED_HANDLE_CACHE_ENABLED.
--   Roll back: turn SHARED_HANDLE_CACHE_ENABLED off first, then run this file.
--   Lookups ask X every time again, as before.
-- Run manually. It also deletes this migration's row, so a later migrate applies it again.
BEGIN;
DROP TABLE IF EXISTS "x_handle_cache";
DELETE FROM drizzle.__drizzle_migrations WHERE name = '20261225121454_x_handle_cache';
COMMIT;
