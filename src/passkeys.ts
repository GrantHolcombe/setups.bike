import { API_BASE, ApiError } from './billing';

// Passkeys (WebAuthn) with the browser's own API, no npm package (the same as PumpMap). The
// addUser Lambda sends options as JSON with base64url strings (@simplewebauthn/server) and takes
// the browser's credential back the same way; see lambdas/SetupDotBikes_AddUser/passkeys.js.
// Newer browsers convert both ways themselves (parseCreationOptionsFromJSON, toJSON); the helpers
// below do it for the rest (iOS before 17.4 among them).
//
// Signing in: the email field asks the browser for a passkey in its autofill suggestions
// (conditional mediation), and the "Sign in with a passkey" button asks with a dialog. Adding one
// needs a Google or email-code sign-in first: the app offers it once afterwards, and the bike
// menu's Passkeys dialog always can.

export interface IPasskey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  backedUp: boolean;
}

export type JsonOptions = Record<string, unknown> & { challenge: string };

interface IDescriptor { id: string; type: string; transports?: string[] }

// TypeScript 4.9's DOM types lack these newer members.
type PkcStatic = typeof PublicKeyCredential & {
  parseCreationOptionsFromJSON?: (json: unknown) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (json: unknown) => PublicKeyCredentialRequestOptions;
  isConditionalMediationAvailable?: () => Promise<boolean>;
  signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
};

const pkc = (): PkcStatic | undefined =>
  typeof window !== 'undefined' && 'PublicKeyCredential' in window
    ? (window.PublicKeyCredential as PkcStatic)
    : undefined;

export function toBase64url(data: ArrayBuffer | ArrayBufferView): string {
  const bytes = data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = '';
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text: string): ArrayBuffer {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

const descriptors = (list: unknown): PublicKeyCredentialDescriptor[] =>
  ((list as IDescriptor[] | undefined) ?? []).map((d) => ({
    ...d,
    type: 'public-key',
    id: fromBase64url(d.id),
    transports: d.transports as AuthenticatorTransport[] | undefined,
  }));

// The API's registration options as the browser wants them.
export function creationOptions(json: JsonOptions): PublicKeyCredentialCreationOptions {
  const native = pkc()?.parseCreationOptionsFromJSON;
  if (native) return native(json);
  const user = json.user as { id: string; name: string; displayName: string };
  return {
    ...(json as unknown as PublicKeyCredentialCreationOptions),
    challenge: fromBase64url(json.challenge),
    user: { ...user, id: fromBase64url(user.id) },
    excludeCredentials: descriptors(json.excludeCredentials),
  };
}

// The API's sign-in options as the browser wants them.
export function requestOptions(json: JsonOptions): PublicKeyCredentialRequestOptions {
  const native = pkc()?.parseRequestOptionsFromJSON;
  if (native) return native(json);
  return {
    ...(json as unknown as PublicKeyCredentialRequestOptions),
    challenge: fromBase64url(json.challenge),
    allowCredentials: descriptors(json.allowCredentials),
  };
}

type AnyResponse = AuthenticatorResponse & {
  attestationObject?: ArrayBuffer;
  getTransports?: () => string[];
  authenticatorData?: ArrayBuffer;
  signature?: ArrayBuffer;
  userHandle?: ArrayBuffer | null;
};

// A credential from create() or get() as JSON for the API.
export function credentialJson(credential: PublicKeyCredential): Record<string, unknown> {
  const withJson = credential as unknown as { toJSON?: () => unknown };
  if (typeof withJson.toJSON === 'function') return withJson.toJSON() as Record<string, unknown>;
  const r = credential.response as AnyResponse;
  const response: Record<string, unknown> = { clientDataJSON: toBase64url(r.clientDataJSON) };
  if (r.attestationObject) {
    response.attestationObject = toBase64url(r.attestationObject);
    response.transports = r.getTransports?.() ?? [];
  }
  if (r.authenticatorData) response.authenticatorData = toBase64url(r.authenticatorData);
  if (r.signature) response.signature = toBase64url(r.signature);
  if (r.userHandle) response.userHandle = toBase64url(r.userHandle);
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: credential.type,
    response,
    authenticatorAttachment: (credential as { authenticatorAttachment?: string | null }).authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
  };
}

// Whether this browser can use passkeys at all (hides the button and the menu item if not).
export const passkeysSupported = () =>
  !!pkc() && typeof navigator !== 'undefined' && typeof navigator.credentials?.get === 'function';

// Whether the email field can offer passkeys in its autofill suggestions.
export async function autofillAvailable(): Promise<boolean> {
  try {
    return (await pkc()?.isConditionalMediationAvailable?.()) === true;
  } catch {
    return false;
  }
}

// Whether this device can make a passkey itself (Face ID, a fingerprint, Windows Hello...).
export async function deviceCanMakePasskeys(): Promise<boolean> {
  try {
    return (await pkc()?.isUserVerifyingPlatformAuthenticatorAvailable()) === true;
  } catch {
    return false;
  }
}

function deviceOf(ua: string, touchPoints: number): string {
  if (/iphone/i.test(ua)) return 'iPhone';
  if (/ipad/i.test(ua) || (ua.includes('Macintosh') && touchPoints > 1)) return 'iPad';
  if (/android/i.test(ua)) return 'Android';
  if (/cros/i.test(ua)) return 'Chromebook';
  if (/macintosh|mac os x/i.test(ua)) return 'Mac';
  if (/windows/i.test(ua)) return 'Windows';
  if (/linux/i.test(ua)) return 'Linux';
  return '';
}

function browserOf(ua: string): string {
  if (/edg(e|a|ios)?\//i.test(ua)) return 'Edge';
  if (/firefox|fxios/i.test(ua)) return 'Firefox';
  if (/samsungbrowser/i.test(ua)) return 'Samsung Internet';
  if (/chrome|crios|chromium/i.test(ua)) return 'Chrome';
  if (/safari/i.test(ua)) return 'Safari';
  return '';
}

// A starting name for a new passkey, e.g. "iPhone (Safari)". It can be renamed.
export function deviceName(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): string {
  const device = deviceOf(ua, touchPoints);
  const browser = browserOf(ua);
  if (device && browser) return `${device} (${browser})`;
  return device || browser || 'Passkey';
}

// What unlocks a passkey on this device, for the offer's wording.
export function unlockName(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): string {
  const device = deviceOf(ua, touchPoints);
  if (device === 'iPhone' || device === 'iPad') return 'Face ID';
  if (device === 'Mac') return 'Touch ID';
  if (device === 'Windows') return 'Windows Hello';
  if (device === 'Android') return 'your fingerprint';
  return 'your screen lock';
}

// Cancelled by the person (or by us): not an error worth showing.
export const wasCancelled = (e: unknown) =>
  e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError');

// The browser's error in words for the person.
export function passkeyMessage(e: unknown): string {
  if (e instanceof DOMException && e.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  if (e instanceof DOMException && e.name === 'SecurityError') return "Passkeys don't work on this address. Open setups.bike.";
  return (e as Error)?.message || "That passkey didn't work. Try again.";
}

// Tells the device to stop offering a passkey the server no longer knows (where supported).
function forgetPasskey(rpId: string, credentialId: string) {
  pkc()?.signalUnknownCredential?.({ rpId, credentialId }).catch(() => {});
}

// ---- The one-time offer after a Google or email-code sign-in -------------------------------
// "Not now" is remembered on this device.
const OFFER_KEY = 'setupsbike.passkeyOffer';

export function offerDismissed(): boolean {
  try { return localStorage.getItem(OFFER_KEY) === 'dismissed'; } catch { return false; }
}

export function dismissOffer() {
  try { localStorage.setItem(OFFER_KEY, 'dismissed'); } catch { /* blocked storage: asked again next time */ }
}

// ---- API (actions on addUser) ----------------------------------------------------------------
async function post<T>(body: Record<string, unknown>, fallback: string): Promise<T> {
  const res = await fetch(`${API_BASE}/addUser`, { method: 'POST', body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.code, data.error || fallback);
  return data as T;
}

export async function listPasskeys(token: string): Promise<IPasskey[]> {
  return (await post<{ passkeys?: IPasskey[] }>({ action: 'passkeyList', token }, "Couldn't load your passkeys")).passkeys || [];
}

export async function renamePasskey(token: string, id: string, name: string): Promise<IPasskey> {
  return (await post<{ passkey: IPasskey }>({ action: 'passkeyRename', token, id, name }, "Couldn't rename it")).passkey;
}

export async function removePasskey(token: string, id: string): Promise<void> {
  await post({ action: 'passkeyRemove', token, id }, "Couldn't remove it");
}

// Makes a passkey on this device for the signed-in account. Null if the person cancelled.
export async function addPasskey(token: string): Promise<IPasskey | null> {
  const json = await post<JsonOptions>({ action: 'passkeyRegisterOptions', token }, "Couldn't start adding a passkey");
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({ publicKey: creationOptions(json) })) as PublicKeyCredential | null;
  } catch (e) {
    if (wasCancelled(e)) return null;
    throw new Error(passkeyMessage(e), { cause: e });
  }
  if (!credential) return null;
  return (await post<{ passkey: IPasskey }>(
    { action: 'passkeyRegisterVerify', token, credential: credentialJson(credential), name: deviceName() },
    "Couldn't add the passkey",
  )).passkey;
}

// Signs in with a passkey: a browser dialog from the button, or `conditional` for the email
// field's autofill (waits until one is picked, or until `signal` aborts). The app token, or null
// if cancelled.
export async function signInWithPasskey(opts: { conditional?: boolean; signal?: AbortSignal } = {}): Promise<string | null> {
  let json: JsonOptions;
  try {
    json = await post<JsonOptions>({ action: 'passkeySignInOptions' }, "Couldn't start passkey sign-in");
  } catch (e) {
    // The autofill request waits in the background: nobody asked yet, so nothing to show.
    if (opts.conditional) return null;
    throw e;
  }
  if (opts.signal?.aborted) return null;
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: requestOptions(json),
      mediation: opts.conditional ? ('conditional' as CredentialMediationRequirement) : undefined,
      signal: opts.signal,
    })) as PublicKeyCredential | null;
  } catch (e) {
    if (wasCancelled(e)) return null;
    // The autofill request fails on its own where the browser can't list passkeys (no
    // authenticator, an older browser). Nobody picked one, so there's nothing to tell them; the
    // button and the email code still work. Once a passkey is picked, errors below still show.
    if (opts.conditional) { console.info('Passkey autofill unavailable:', e); return null; }
    throw new Error(passkeyMessage(e), { cause: e });
  }
  if (!credential) return null;
  try {
    return (await post<{ token: string }>(
      { action: 'passkeySignInVerify', credential: credentialJson(credential) }, "Couldn't sign in",
    )).token;
  } catch (e) {
    // Removed in the Passkeys dialog, or the account is gone: stop the device offering it.
    if (e instanceof ApiError && e.status === 404) forgetPasskey(String(json.rpId), credential.id);
    throw e;
  }
}
