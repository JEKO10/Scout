-- Rollback for 20261126185500_beta_requests (Day 48). Drops the beta request
-- list and the public rate-limit counters (their contents are lost). Run only
-- after the code that uses them is no longer deployed.
DROP TABLE IF EXISTS "public_rate_limits";
DROP TABLE IF EXISTS "beta_requests";
DROP TYPE IF EXISTS "beta_request_status";
