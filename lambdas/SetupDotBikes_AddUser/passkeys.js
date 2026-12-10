// Passkeys (WebAuthn): sign in with Face ID, a fingerprint, the screen lock or a security key
// (card "Sign-in with passkey", the same shape as PumpMap's). @simplewebauthn/server does the
// cryptography; this file does the bookkeeping.
//
// A passkey only signs in to an account that already exists: you sign in with Google or an email
// code, then add one. It isn't a provider in ./providers, because those go through accountFor(),
// which links by email and writes auth_identity; a passkey goes straight to its user.
//
// Actions (all on addUser, as { action, ... } in the JSON body):
//   passkeyRegisterOptions { token }                       -> creation options (JSON)
//   passkeyRegisterVerify  { token, credential, name }     -> { passkey }
//   passkeySignInOptions   {}                              -> request options (JSON), per-IP limit
//   passkeySignInVerify    { credential }                  -> { token, isNew: false }
//   passkeyList            { token }                       -> { passkeys: [...] }
//   passkeyRename          { token, id, name }             -> { passkey }
//   passkeyRemove          { token, id }                   -> { removed: true }
//
// Every ceremony gets a fresh random challenge (webauthn_challenge, migration 013) that is used up
// when it's checked and expires after CHALLENGE_MINUTES. Passkeys are discoverable, so the device
// offers them without an email being typed.
//
// Domains: PASSKEY_ORIGINS lists the pages allowed to use passkeys, e.g.
// "https://setups.bike,http://localhost:3000". Each origin's host is its RP ID, so a passkey made
// on setups.bike works only there and one made on localhost only there. Options are made for the
// origin the request came from; www redirects at Cloudflare, so it needs no entry.

const crypto = require("crypto");

const webauthn = import("@simplewebauthn/server"); // ES module: loaded once per cold start
// If the import ever fails, only passkey actions fail (where it's awaited); without this the
// unhandled rejection would crash the whole Lambda, Google and email sign-in included.
webauthn.catch((err) => console.error("could not load @simplewebauthn/server:", err));

const CHALLENGE_MINUTES = 5;
const MAX_PASSKEYS = 10; // Grant, 2026-12-08
// Each opening of the sign-in dialog asks for options once (for the email field's suggestions),
// so this is roomier than the email-code limit. Counted per IP and per site (RP ID), so test runs
// on localhost can't use up the live site's allowance for the same home connection (2026-12-09).
const LIMIT_SIGNIN_OPTIONS_PER_IP_HOUR = 60;
const NAME_LENGTH = 60;
const TRANSPORTS = new Set(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]);

const ok = (body) => ({ status: 200, body });
const fail = (status, error, code) => ({ status, body: code ? { error, code } : { error } });

const b64url = (buf) => Buffer.from(buf).toString("base64url");

function config(env = process.env) {
  const origins = String(env.PASSKEY_ORIGINS || "")
    .split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
  const rpIDs = [...new Set(origins.map((o) => { try { return new URL(o).hostname; } catch { return null; } }).filter(Boolean))];
  return { origins, rpIDs };
}

// The RP ID for a request: the host of its Origin header, if that origin is allowed.
function rpFor(cfg, origin) {
  const o = typeof origin === "string" ? origin.replace(/\/+$/, "") : "";
  if (!cfg.origins.includes(o)) return null;
  return new URL(o).hostname;
}

const cleanName = (name) => {
  const n = (typeof name === "string" ? name : "").trim().replace(/\s+/g, " ").slice(0, NAME_LENGTH);
  return n || "Passkey";
};

// The challenge the browser signed, from the response's clientDataJSON; null if unreadable.
function challengeOf(credential) {
  try {
    const json = JSON.parse(Buffer.from(credential.response.clientDataJSON, "base64url").toString("utf8"));
    return typeof json.challenge === "string" && json.challenge ? json.challenge : null;
  } catch {
    return null;
  }
}

const listItem = (row) => ({
  id: String(row.webauthn_credential_id),
  name: row.name,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  backedUp: row.backed_up,
});

// ---- Database ------------------------------------------------------------------------------
// Every query that changes or reads a passkey on someone's behalf has app_user_id in its WHERE,
// so one person can never touch another's.
const sqlStore = (db) => ({
  async cleanup() {
    await db.query("DELETE FROM webauthn_challenge WHERE created_at < now() - interval '1 day'");
  },
  async signinOptionsLastHour(ip, rpID) {
    const r = await db.query(
      `SELECT count(*) AS n FROM webauthn_challenge
        WHERE purpose = 'signin' AND request_ip = $1 AND rp_id = $2
          AND created_at > now() - interval '1 hour'`,
      [ip, rpID]
    );
    return Number(r.rows[0].n);
  },
  async newChallenge(challenge, purpose, userId, ip, rpID) {
    await db.query(
      `INSERT INTO webauthn_challenge (challenge, purpose, app_user_id, request_ip, rp_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6::int))`,
      [challenge, purpose, userId, ip, rpID, CHALLENGE_MINUTES]
    );
  },
  // Uses up a challenge: true only once, only while fresh, only for this purpose (and user).
  async takeChallenge(challenge, purpose, userId) {
    const r = await db.query(
      `UPDATE webauthn_challenge SET consumed_at = now()
        WHERE challenge = $1 AND purpose = $2 AND app_user_id IS NOT DISTINCT FROM $3
          AND consumed_at IS NULL AND expires_at > now()
        RETURNING 1`,
      [challenge, purpose, userId]
    );
    return r.rows.length === 1;
  },
  // The user's WebAuthn user handle, made the first time it's needed. Null if the user is gone.
  async userHandle(userId) {
    const r = await db.query(
      `UPDATE app_user SET webauthn_user_handle = COALESCE(webauthn_user_handle, $2)
        WHERE app_user_id = $1
        RETURNING webauthn_user_handle, email_address, first_name, last_name`,
      [userId, crypto.randomBytes(32)]
    );
    return r.rows[0] || null;
  },
  async listFor(userId) {
    return (await db.query(
      `SELECT webauthn_credential_id, credential_id, transports, name, created_at, last_used_at, backed_up
         FROM webauthn_credential WHERE app_user_id = $1 ORDER BY created_at`,
      [userId]
    )).rows;
  },
  // Adds a passkey unless the user already has MAX_PASSKEYS: the row, "full", or "taken".
  async add(userId, c) {
    try {
      const r = await db.query(
        `INSERT INTO webauthn_credential
           (app_user_id, credential_id, public_key, sign_count, transports, aaguid, backed_up, name)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8
          WHERE (SELECT count(*) FROM webauthn_credential WHERE app_user_id = $1) < $9
         RETURNING webauthn_credential_id, name, created_at, last_used_at, backed_up`,
        [userId, c.credentialId, Buffer.from(c.publicKey), c.signCount, c.transports, c.aaguid, c.backedUp, c.name, MAX_PASSKEYS]
      );
      return r.rows[0] || "full";
    } catch (err) {
      if (err && err.code === "23505") return "taken"; // credential_id already stored
      throw err;
    }
  },
  async byCredentialId(credentialId) {
    return (await db.query(
      `SELECT c.webauthn_credential_id, c.app_user_id, c.credential_id, c.public_key, c.sign_count,
              c.transports, u.webauthn_user_handle
         FROM webauthn_credential c JOIN app_user u USING (app_user_id)
        WHERE c.credential_id = $1`,
      [credentialId]
    )).rows[0] || null;
  },
  async recordUse(rowId, signCount, backedUp) {
    await db.query(
      `UPDATE webauthn_credential SET sign_count = $2, backed_up = $3, last_used_at = now()
        WHERE webauthn_credential_id = $1`,
      [rowId, signCount, backedUp]
    );
  },
  async rename(userId, rowId, name) {
    return (await db.query(
      `UPDATE webauthn_credential SET name = $3 WHERE webauthn_credential_id = $2 AND app_user_id = $1
       RETURNING webauthn_credential_id, name, created_at, last_used_at, backed_up`,
      [userId, rowId, name]
    )).rows[0] || null;
  },
  async remove(userId, rowId) {
    const r = await db.query(
      "DELETE FROM webauthn_credential WHERE webauthn_credential_id = $2 AND app_user_id = $1 RETURNING 1",
      [userId, rowId]
    );
    return r.rows.length === 1;
  },
  async user(userId) {
    return (await db.query("SELECT * FROM app_user WHERE app_user_id = $1", [userId])).rows[0] || null;
  },
});

// ---- Actions -------------------------------------------------------------------------------
// ctx: { store, ip, origin, cfg, userId (from the app token, or null), appToken(user) }

async function registerOptions(input, ctx) {
  const rpID = rpFor(ctx.cfg, ctx.origin);
  if (!rpID) return fail(400, "Passkeys don't work on this address. Open setups.bike.");
  const me = await ctx.store.userHandle(ctx.userId);
  if (!me) return fail(401, "Sign in again");
  const existing = await ctx.store.listFor(ctx.userId);
  if (existing.length >= MAX_PASSKEYS) {
    return fail(409, `You have ${MAX_PASSKEYS} passkeys, the most an account can have. Remove one to add another.`, "too_many");
  }
  const { generateRegistrationOptions } = await webauthn;
  await ctx.store.cleanup();
  const challenge = b64url(crypto.randomBytes(32));
  await ctx.store.newChallenge(challenge, "register", ctx.userId, ctx.ip, rpID);
  const options = await generateRegistrationOptions({
    rpName: "Setups.Bike",
    rpID,
    userID: new Uint8Array(me.webauthn_user_handle),
    userName: me.email_address,
    userDisplayName: [me.first_name, me.last_name].filter(Boolean).join(" ") || me.email_address,
    challenge: Buffer.from(challenge, "base64url"),
    timeout: CHALLENGE_MINUTES * 60_000,
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    // The same device can't add a second passkey for this account.
    excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports })),
  });
  return ok(options);
}

async function registerVerify(input, ctx) {
  const credential = input.credential;
  const challenge = credential && challengeOf(credential);
  if (!challenge) return fail(400, "That passkey response wasn't readable. Try again.");
  if (!(await ctx.store.takeChallenge(challenge, "register", ctx.userId))) {
    return fail(400, "That took too long. Try adding the passkey again.", "expired");
  }
  const { verifyRegistrationResponse } = await webauthn;
  let info;
  try {
    const result = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: challenge,
      expectedOrigin: ctx.cfg.origins,
      expectedRPID: ctx.cfg.rpIDs,
      requireUserVerification: false,
    });
    if (!result.verified) throw new Error("not verified");
    info = result.registrationInfo;
  } catch (err) {
    console.log("passkey registration refused:", String(err && err.message));
    return fail(400, "That passkey couldn't be checked. Try again.");
  }
  const transports = ((credential.response && credential.response.transports) || []).filter((t) => TRANSPORTS.has(t));
  const added = await ctx.store.add(ctx.userId, {
    credentialId: info.credential.id,
    publicKey: info.credential.publicKey,
    signCount: info.credential.counter,
    transports,
    aaguid: info.aaguid,
    backedUp: info.credentialBackedUp,
    name: cleanName(input.name),
  });
  if (added === "taken") return fail(409, "That passkey is already added.", "taken");
  if (added === "full") {
    return fail(409, `You have ${MAX_PASSKEYS} passkeys, the most an account can have. Remove one to add another.`, "too_many");
  }
  console.log("passkey added for user", ctx.userId);
  return ok({ passkey: listItem(added) });
}

async function signInOptions(input, ctx) {
  const rpID = rpFor(ctx.cfg, ctx.origin);
  if (!rpID) return fail(400, "Passkeys don't work on this address. Open setups.bike.");
  if (ctx.ip && (await ctx.store.signinOptionsLastHour(ctx.ip, rpID)) >= LIMIT_SIGNIN_OPTIONS_PER_IP_HOUR) {
    console.log("passkey sign-in options rate limited");
    return fail(429, "Too many sign-in attempts. Wait a few minutes and try again.");
  }
  const { generateAuthenticationOptions } = await webauthn;
  await ctx.store.cleanup();
  const challenge = b64url(crypto.randomBytes(32));
  await ctx.store.newChallenge(challenge, "signin", null, ctx.ip, rpID);
  const options = await generateAuthenticationOptions({
    rpID,
    challenge: Buffer.from(challenge, "base64url"),
    timeout: CHALLENGE_MINUTES * 60_000,
    userVerification: "preferred",
    allowCredentials: [], // discoverable: the device lists the accounts it has
  });
  return ok(options);
}

async function signInVerify(input, ctx) {
  const credential = input.credential;
  const challenge = credential && challengeOf(credential);
  if (!challenge || typeof credential.id !== "string") {
    return fail(400, "That passkey response wasn't readable. Try again.");
  }
  if (!(await ctx.store.takeChallenge(challenge, "signin", null))) {
    return fail(400, "That took too long. Try signing in again.", "expired");
  }
  const row = await ctx.store.byCredentialId(credential.id);
  if (!row) {
    // Removed in the Passkeys dialog, or the account was deleted.
    return fail(404, "That passkey isn't on a Setups.Bike account anymore. Sign in with Google or an email code.", "unknown_passkey");
  }
  const handle = credential.response && credential.response.userHandle;
  if (handle && row.webauthn_user_handle && handle !== b64url(row.webauthn_user_handle)) {
    return fail(400, "That passkey couldn't be checked. Try again.");
  }
  const { verifyAuthenticationResponse } = await webauthn;
  let info;
  try {
    const result = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: challenge,
      expectedOrigin: ctx.cfg.origins,
      expectedRPID: ctx.cfg.rpIDs,
      credential: {
        id: row.credential_id,
        publicKey: new Uint8Array(row.public_key),
        counter: Number(row.sign_count),
        transports: row.transports,
      },
      requireUserVerification: false,
    });
    // The library also refuses a counter that went backwards (a cloned authenticator).
    if (!result.verified) throw new Error("not verified");
    info = result.authenticationInfo;
  } catch (err) {
    console.log("passkey sign-in refused:", String(err && err.message));
    return fail(400, "That passkey couldn't be checked. Try again.");
  }
  await ctx.store.recordUse(row.webauthn_credential_id, info.newCounter, info.credentialBackedUp);
  const user = await ctx.store.user(row.app_user_id);
  if (!user) return fail(404, "That passkey isn't on a Setups.Bike account anymore.", "unknown_passkey");
  console.log("signed in user", user.app_user_id, "via passkey");
  return ok({ token: await ctx.appToken(user), isNew: false });
}

async function list(input, ctx) {
  return ok({ passkeys: (await ctx.store.listFor(ctx.userId)).map(listItem) });
}

const rowId = (v) => (/^\d{1,18}$/.test(String(v)) ? String(v) : null);

async function rename(input, ctx) {
  const id = rowId(input.id);
  if (!id) return fail(404, "That passkey wasn't found.");
  const row = await ctx.store.rename(ctx.userId, id, cleanName(input.name));
  return row ? ok({ passkey: listItem(row) }) : fail(404, "That passkey wasn't found.");
}

async function remove(input, ctx) {
  const id = rowId(input.id);
  if (!id || !(await ctx.store.remove(ctx.userId, id))) return fail(404, "That passkey wasn't found.");
  console.log("passkey removed for user", ctx.userId);
  return ok({ removed: true });
}

// action -> [handler, needs a signed-in user]
const ACTIONS = {
  passkeyRegisterOptions: [registerOptions, true],
  passkeyRegisterVerify: [registerVerify, true],
  passkeySignInOptions: [signInOptions, false],
  passkeySignInVerify: [signInVerify, false],
  passkeyList: [list, true],
  passkeyRename: [rename, true],
  passkeyRemove: [remove, true],
};

const isPasskeyAction = (action) => Object.prototype.hasOwnProperty.call(ACTIONS, action);

// Runs one passkey action. ctx.userId is null when the token was missing or invalid.
async function handle(action, input, ctx) {
  const [fn, needsUser] = ACTIONS[action];
  if (needsUser && !ctx.userId) return fail(401, "Sign in again");
  return fn(input, ctx);
}

module.exports = { isPasskeyAction, handle, sqlStore, config, MAX_PASSKEYS, CHALLENGE_MINUTES, cleanName };
