-- 014_challenge_rp_id.sql
-- The per-IP limit on passkey sign-in options (60 an hour) counts each site separately.
--
-- Why: the live site and local development (npm start, npm run e2e, the visual check) call the
-- same API. On 2026-12-09 an evening of test runs on localhost used up the hour's allowance for
-- the home IP, and Grant's own passkey sign-in on setups.bike got "Too many sign-in attempts".
--
-- webauthn_challenge.rp_id: the RP ID (site host) the options were made for: 'setups.bike' or
-- 'localhost'. AddUser only accepts origins listed in PASSKEY_ORIGINS, so a forged Origin header
-- can't make new buckets; at most it reaches the other listed site's.
-- Rows from before this migration have no rp_id and simply age out of the hour.
--
-- Order: apply this first (the current AddUser ignores the new column), then deploy AddUser.
--
--   1. Dry run (rolls back):  psql ... -f db/migrations/014_challenge_rp_id.sql
--   2. Apply:                 psql ... -v apply=1 -f db/migrations/014_challenge_rp_id.sql

\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE webauthn_challenge ADD COLUMN IF NOT EXISTS rp_id text;

-- should list rp_id | text
SELECT column_name, data_type FROM information_schema.columns
 WHERE table_name = 'webauthn_challenge' AND column_name = 'rp_id';

\if :{?apply}
  COMMIT;
  \echo 'APPLIED: webauthn_challenge.rp_id added.'
\else
  ROLLBACK;
  \echo 'DRY RUN ONLY: rolled back. Re-run with -v apply=1 to apply.'
\endif
