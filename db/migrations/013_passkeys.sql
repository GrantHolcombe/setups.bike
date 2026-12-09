-- 013_passkeys.sql
-- Sign-in with a passkey (card "Sign-in with passkey"; the same shape as PumpMap's 0013).
--
-- webauthn_credential: one row per passkey. Only the public half is stored; the private key and
-- any face or fingerprint data never leave the person's device.
--   credential_id   the authenticator's id for it, base64url (what the browser sends back)
--   public_key      COSE public key, checked against each sign-in's signature
--   sign_count      the authenticator's counter; a sign-in with a lower one is refused (cloned key)
--   transports      how the browser can reach it (internal, hybrid, usb, ...), for excludeCredentials
--   aaguid          the authenticator model's id (e.g. iCloud Keychain, Google Password Manager)
--   backed_up       synced passkey (true) or bound to one device (false)
--   name            shown in the Passkeys dialog; starts as the device ("iPhone (Safari)"), renamable
-- Deleted with the account (ON DELETE CASCADE).
--
-- webauthn_challenge: one random challenge per options call, single use, 5 minutes. purpose is
-- register (signed in, app_user_id set) or signin (no user yet). request_ip is for the per-IP
-- limit on sign-in options. AddUser deletes rows older than a day on each options call.
--
-- app_user.webauthn_user_handle: the random id the passkey stores for its account (WebAuthn's
-- user.id). Never the app_user_id or the email, so the device holds nothing that identifies us.
-- Filled the first time someone adds a passkey.
--
-- New tables get the setupsbike_app grants automatically (see 006_app_role.sql).
--
--   1. Dry run (rolls back):  psql ... -f db/migrations/013_passkeys.sql
--   2. Apply:                 psql ... -v apply=1 -f db/migrations/013_passkeys.sql

\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE app_user ADD COLUMN IF NOT EXISTS webauthn_user_handle bytea;
CREATE UNIQUE INDEX IF NOT EXISTS app_user_webauthn_user_handle_key
    ON app_user (webauthn_user_handle) WHERE webauthn_user_handle IS NOT NULL;

CREATE TABLE IF NOT EXISTS webauthn_credential (
    webauthn_credential_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    app_user_id bigint NOT NULL REFERENCES app_user (app_user_id) ON DELETE CASCADE,
    credential_id text NOT NULL UNIQUE,
    public_key bytea NOT NULL,
    sign_count bigint NOT NULL DEFAULT 0,
    transports text[] NOT NULL DEFAULT '{}',
    aaguid text,
    backed_up boolean NOT NULL DEFAULT false,
    name text NOT NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    last_used_at timestamp with time zone,
    CONSTRAINT webauthn_credential_name_check CHECK (char_length(name) BETWEEN 1 AND 60)
);

CREATE INDEX IF NOT EXISTS webauthn_credential_user_idx ON webauthn_credential (app_user_id);

CREATE TABLE IF NOT EXISTS webauthn_challenge (
    webauthn_challenge_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    challenge text NOT NULL UNIQUE,
    purpose text NOT NULL,
    app_user_id bigint REFERENCES app_user (app_user_id) ON DELETE CASCADE,
    request_ip text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    CONSTRAINT webauthn_challenge_purpose_check CHECK (purpose = ANY (ARRAY['register'::text, 'signin'::text])),
    CONSTRAINT webauthn_challenge_user_check CHECK ((purpose = 'register') = (app_user_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS webauthn_challenge_ip_idx ON webauthn_challenge (request_ip, created_at);
CREATE INDEX IF NOT EXISTS webauthn_challenge_created_idx ON webauthn_challenge (created_at);

\echo
\echo '== Grants for the Lambdas (expect DELETE, INSERT, SELECT, UPDATE on both) =='
SELECT table_name, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS setupsbike_app
  FROM information_schema.role_table_grants
 WHERE grantee = 'setupsbike_app' AND table_name IN ('webauthn_credential', 'webauthn_challenge')
 GROUP BY table_name ORDER BY table_name;

\if :{?apply}
  COMMIT;
  \echo 'APPLIED: webauthn_credential, webauthn_challenge and app_user.webauthn_user_handle created.'
\else
  ROLLBACK;
  \echo 'DRY RUN ONLY: rolled back. Re-run with -v apply=1 to apply.'
\endif
