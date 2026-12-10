// Unit tests for passkeys.js: node --test (npm test in this folder).
//
// A small software authenticator below makes and signs real passkeys (P-256, "none" attestation),
// so @simplewebauthn/server checks genuine responses. The database is an in-memory store with
// the same methods and rules as sqlStore(); the SQL itself runs in the e2e tests (e2e/passkeys.spec.ts).

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const passkeys = require("./passkeys");

const ORIGIN = "https://setups.bike";
const cfg = passkeys.config({ PASSKEY_ORIGINS: "https://setups.bike, http://localhost:3000/" });
const b64 = (b) => Buffer.from(b).toString("base64url");

// ---- CBOR, just enough for attestation objects and COSE keys ----
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
  };
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") { const s = Buffer.from(v); return Buffer.concat([head(3, s.length), s]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) {
    return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  }
  throw new Error("cbor: unsupported " + typeof v);
}

// ---- A software authenticator ----
function authenticator() {
  const creds = []; // { id, key, counter, userHandle, rpID }
  const sha = (b) => crypto.createHash("sha256").update(b).digest();
  const clientData = (type, challenge, origin) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    creds,
    create(options, { origin = ORIGIN } = {}) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = publicKey.export({ format: "jwk" });
      const id = crypto.randomBytes(16);
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
      const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
      const authData = Buffer.concat([
        sha(options.rp.id), Buffer.from([0x01 | 0x04 | 0x08 | 0x10 | 0x40]), Buffer.alloc(4),
        Buffer.alloc(16), len, id, cose,
      ]);
      creds.push({ id, key: privateKey, counter: 0, userHandle: options.user.id, rpID: options.rp.id });
      return {
        id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: b64(clientData("webauthn.create", options.challenge, origin)),
          attestationObject: b64(cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))),
          transports: ["internal", "hybrid", "made-up"],
        },
      };
    },
    get(options, { origin = ORIGIN, cred = creds[creds.length - 1], counter } = {}) {
      cred.counter = counter !== undefined ? counter : cred.counter + 1;
      const count = Buffer.alloc(4); count.writeUInt32BE(cred.counter);
      const authData = Buffer.concat([sha(options.rpId), Buffer.from([0x01 | 0x04 | 0x08 | 0x10]), count]);
      const cd = clientData("webauthn.get", options.challenge, origin);
      const signature = crypto.sign("sha256", Buffer.concat([authData, sha(cd)]), cred.key);
      return {
        id: b64(cred.id), rawId: b64(cred.id), type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: b64(cd), authenticatorData: b64(authData),
          signature: b64(signature), userHandle: cred.userHandle,
        },
      };
    },
  };
}

// ---- An in-memory store with sqlStore()'s methods ----
function memoryStore() {
  const s = {
    users: new Map([
      [1, { app_user_id: 1, email_address: "a@example.com", first_name: "Ann", last_name: "", webauthn_user_handle: null }],
      [2, { app_user_id: 2, email_address: "b@example.com", first_name: "Bo", last_name: "", webauthn_user_handle: null }],
    ]),
    challenges: [],
    creds: [],
    nextId: 1,
    async cleanup() {},
    async signinOptionsLastHour(ip, rpID) {
      return s.challenges.filter((c) => c.purpose === "signin" && c.ip === ip && c.rpID === rpID).length;
    },
    async newChallenge(challenge, purpose, userId, ip, rpID) {
      s.challenges.push({ challenge, purpose, userId, ip, rpID, expires: Date.now() + 5 * 60_000, consumed: false });
    },
    async takeChallenge(challenge, purpose, userId) {
      const c = s.challenges.find((x) => x.challenge === challenge && x.purpose === purpose &&
        x.userId === userId && !x.consumed && x.expires > Date.now());
      if (!c) return false;
      c.consumed = true;
      return true;
    },
    async userHandle(userId) {
      const u = s.users.get(userId);
      if (!u) return null;
      u.webauthn_user_handle = u.webauthn_user_handle || crypto.randomBytes(32);
      return u;
    },
    async listFor(userId) { return s.creds.filter((c) => c.app_user_id === userId); },
    async add(userId, c) {
      if (s.creds.some((x) => x.credential_id === c.credentialId)) return "taken";
      if (s.creds.filter((x) => x.app_user_id === userId).length >= passkeys.MAX_PASSKEYS) return "full";
      const row = {
        webauthn_credential_id: String(s.nextId++), app_user_id: userId, credential_id: c.credentialId,
        public_key: Buffer.from(c.publicKey), sign_count: c.signCount, transports: c.transports,
        name: c.name, created_at: new Date(), last_used_at: null, backed_up: c.backedUp,
      };
      s.creds.push(row);
      return row;
    },
    async byCredentialId(id) {
      const c = s.creds.find((x) => x.credential_id === id);
      return c ? { ...c, webauthn_user_handle: s.users.get(c.app_user_id).webauthn_user_handle } : null;
    },
    async recordUse(rowId, signCount, backedUp) {
      const c = s.creds.find((x) => x.webauthn_credential_id === rowId);
      Object.assign(c, { sign_count: signCount, backed_up: backedUp, last_used_at: new Date() });
    },
    async rename(userId, rowId, name) {
      const c = s.creds.find((x) => x.webauthn_credential_id === rowId && x.app_user_id === userId);
      if (c) c.name = name;
      return c || null;
    },
    async remove(userId, rowId) {
      const i = s.creds.findIndex((x) => x.webauthn_credential_id === rowId && x.app_user_id === userId);
      if (i < 0) return false;
      s.creds.splice(i, 1);
      return true;
    },
    async user(userId) { return s.users.get(userId) || null; },
  };
  return s;
}

const setup = () => {
  const store = memoryStore();
  const ctx = (extra = {}) => ({
    store, cfg, ip: "203.0.113.9", origin: ORIGIN, userId: null,
    appToken: async (u) => `token-for-${u.app_user_id}`, ...extra,
  });
  const run = (action, input = {}, extra = {}) => passkeys.handle(action, input, ctx(extra));
  return { store, run, device: authenticator() };
};

// Signs in as user 1, adds a passkey from the device, and returns the add result.
async function addOne(t, { userId = 1, name = "iPhone (Safari)" } = {}) {
  const opts = await t.run("passkeyRegisterOptions", {}, { userId });
  assert.equal(opts.status, 200);
  return t.run("passkeyRegisterVerify", { credential: t.device.create(opts.body), name }, { userId });
}

async function signIn(t, getOpts = {}, extra = {}) {
  const opts = await t.run("passkeySignInOptions", {}, extra);
  assert.equal(opts.status, 200);
  return t.run("passkeySignInVerify", { credential: t.device.get(opts.body, getOpts) }, extra);
}

test("config: each allowed origin's host is an RP ID", () => {
  assert.deepEqual(cfg.origins, ["https://setups.bike", "http://localhost:3000"]);
  assert.deepEqual(cfg.rpIDs, ["setups.bike", "localhost"]);
});

test("add a passkey, then sign in with it", async () => {
  const t = setup();
  const added = await addOne(t);
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.passkey.name, "iPhone (Safari)");
  assert.deepEqual(t.store.creds[0].transports, ["internal", "hybrid"]); // unknown ones dropped

  const res = await signIn(t);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { token: "token-for-1", isNew: false });
  assert.equal(t.store.creds[0].sign_count, 1);
  assert.ok(t.store.creds[0].last_used_at);
});

test("registration options: discoverable, the user's random handle, and this device excluded", async () => {
  const t = setup();
  await addOne(t);
  const opts = (await t.run("passkeyRegisterOptions", {}, { userId: 1 })).body;
  assert.equal(opts.rp.id, "setups.bike");
  assert.equal(opts.authenticatorSelection.residentKey, "required");
  assert.equal(opts.user.id, b64(t.store.users.get(1).webauthn_user_handle));
  assert.notEqual(opts.user.id, b64("1"));
  assert.deepEqual(opts.excludeCredentials.map((c) => c.id), [t.store.creds[0].credential_id]);
});

test("options are made for the page's own domain; other origins are refused", async () => {
  const t = setup();
  const local = await t.run("passkeySignInOptions", {}, { origin: "http://localhost:3000" });
  assert.equal(local.body.rpId, "localhost");
  const evil = await t.run("passkeySignInOptions", {}, { origin: "https://setups.bike.evil.example" });
  assert.equal(evil.status, 400);
  const none = await t.run("passkeyRegisterOptions", {}, { userId: 1, origin: null });
  assert.equal(none.status, 400);
});

test("a response signed for another origin is refused", async () => {
  const t = setup();
  const opts = (await t.run("passkeyRegisterOptions", {}, { userId: 1 })).body;
  const res = await t.run("passkeyRegisterVerify",
    { credential: t.device.create(opts, { origin: "https://evil.example" }) }, { userId: 1 });
  assert.equal(res.status, 400);
  assert.equal(t.store.creds.length, 0);
});

test("a replayed challenge is refused", async () => {
  const t = setup();
  await addOne(t);
  const opts = (await t.run("passkeySignInOptions")).body;
  const credential = t.device.get(opts);
  assert.equal((await t.run("passkeySignInVerify", { credential })).status, 200);
  const again = await t.run("passkeySignInVerify", { credential });
  assert.equal(again.status, 400);
  assert.equal(again.body.code, "expired");
});

test("an expired challenge is refused", async () => {
  const t = setup();
  await addOne(t);
  const opts = (await t.run("passkeySignInOptions")).body;
  t.store.challenges.forEach((c) => { c.expires = Date.now() - 1; });
  const res = await t.run("passkeySignInVerify", { credential: t.device.get(opts) });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, "expired");
});

test("a registration challenge can't be used to sign in, nor another user's", async () => {
  const t = setup();
  await addOne(t);
  const regOpts = (await t.run("passkeyRegisterOptions", {}, { userId: 1 })).body;
  const signin = await t.run("passkeySignInVerify",
    { credential: t.device.get({ challenge: regOpts.challenge, rpId: "setups.bike" }) });
  assert.equal(signin.status, 400);
  const asOther = await t.run("passkeyRegisterVerify", { credential: t.device.create(regOpts) }, { userId: 2 });
  assert.equal(asOther.status, 400);
});

test("a sign_count that goes backwards (a cloned key) is refused", async () => {
  const t = setup();
  await addOne(t);
  assert.equal((await signIn(t, { counter: 5 })).status, 200);
  const res = await signIn(t, { counter: 3 });
  assert.equal(res.status, 400);
  assert.equal(t.store.creds[0].sign_count, 5);
});

test("a bad signature is refused", async () => {
  const t = setup();
  await addOne(t);
  const opts = (await t.run("passkeySignInOptions")).body;
  const credential = t.device.get(opts);
  const sig = Buffer.from(credential.response.signature, "base64url");
  sig[sig.length - 1] ^= 1;
  credential.response.signature = b64(sig);
  assert.equal((await t.run("passkeySignInVerify", { credential })).status, 400);
});

test("a passkey no longer on any account says so (404)", async () => {
  const t = setup();
  await addOne(t);
  t.store.creds.length = 0;
  const res = await signIn(t);
  assert.equal(res.status, 404);
  assert.equal(res.body.code, "unknown_passkey");
});

test("sign-in options are rate limited per IP", async () => {
  const t = setup();
  for (let i = 0; i < 60; i++) assert.equal((await t.run("passkeySignInOptions")).status, 200);
  assert.equal((await t.run("passkeySignInOptions")).status, 429);
  assert.equal((await t.run("passkeySignInOptions", {}, { ip: "198.51.100.1" })).status, 200);
});

test("localhost test runs don't use up the live site's sign-in allowance", async () => {
  const t = setup();
  const local = { origin: "http://localhost:3000" };
  for (let i = 0; i < 60; i++) assert.equal((await t.run("passkeySignInOptions", {}, local)).status, 200);
  assert.equal((await t.run("passkeySignInOptions", {}, local)).status, 429);
  // same IP on the live site: its own 60
  assert.equal((await t.run("passkeySignInOptions")).status, 200);
  // an origin that isn't listed gets no allowance at all
  assert.equal((await t.run("passkeySignInOptions", {}, { origin: "https://evil.example" })).status, 400);
});

test("at most 10 passkeys per account", async () => {
  const t = setup();
  for (let i = 0; i < passkeys.MAX_PASSKEYS; i++) assert.equal((await addOne(t)).status, 200);
  const opts = await t.run("passkeyRegisterOptions", {}, { userId: 1 });
  assert.equal(opts.status, 409);
  assert.equal(opts.body.code, "too_many");
});

test("the same passkey can't be added twice", async () => {
  const t = setup();
  await addOne(t);
  const opts = (await t.run("passkeyRegisterOptions", {}, { userId: 1 })).body;
  const cred = t.device.create(opts);
  t.store.creds[0].credential_id = cred.id; // pretend the device reused its id
  const res = await t.run("passkeyRegisterVerify", { credential: cred }, { userId: 1 });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, "taken");
});

test("list, rename and remove only touch your own passkeys", async () => {
  const t = setup();
  await addOne(t, { userId: 1 });
  await addOne(t, { userId: 2, name: "Bo's laptop" });
  const [mine] = (await t.run("passkeyList", {}, { userId: 1 })).body.passkeys;
  const [theirs] = (await t.run("passkeyList", {}, { userId: 2 })).body.passkeys;
  assert.equal(mine.name, "iPhone (Safari)");
  assert.ok(mine.createdAt);

  assert.equal((await t.run("passkeyRename", { id: theirs.id, name: "mine now" }, { userId: 1 })).status, 404);
  assert.equal((await t.run("passkeyRemove", { id: theirs.id }, { userId: 1 })).status, 404);
  assert.equal(t.store.creds.find((c) => c.app_user_id === 2).name, "Bo's laptop");

  const renamed = await t.run("passkeyRename", { id: mine.id, name: "  Gym   phone  " }, { userId: 1 });
  assert.equal(renamed.body.passkey.name, "Gym phone");
  assert.equal((await t.run("passkeyRemove", { id: mine.id }, { userId: 1 })).status, 200);
  assert.deepEqual((await t.run("passkeyList", {}, { userId: 1 })).body.passkeys, []);
  assert.equal((await t.run("passkeyRemove", { id: "1 OR 1=1" }, { userId: 1 })).status, 404);
});

test("account actions need a signed-in user", async () => {
  const t = setup();
  for (const action of ["passkeyRegisterOptions", "passkeyRegisterVerify", "passkeyList", "passkeyRename", "passkeyRemove"]) {
    assert.equal((await t.run(action, {})).status, 401, action);
  }
});

test("names are trimmed, capped and never empty", () => {
  assert.equal(passkeys.cleanName("  a \n b "), "a b");
  assert.equal(passkeys.cleanName("x".repeat(80)).length, 60);
  assert.equal(passkeys.cleanName(""), "Passkey");
  assert.equal(passkeys.cleanName(undefined), "Passkey");
});
