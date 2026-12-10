import {
  creationOptions, credentialJson, deviceName, dismissOffer, fromBase64url, offerDismissed, passkeyMessage,
  requestOptions, signInWithPasskey, toBase64url, unlockName, wasCancelled,
} from './passkeys';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const PIXEL = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const WINDOWS_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0';
const WINDOWS_FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';

const bytes = (...b: number[]) => new Uint8Array(b);

describe('base64url', () => {
  it('round-trips every byte value without padding or + /', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    const text = toBase64url(all);
    expect(text).not.toMatch(/[+/=]/);
    expect(new Uint8Array(fromBase64url(text))).toEqual(all);
  });
  it("matches the API's encoding", () => {
    expect(toBase64url(bytes(0xfb, 0xff))).toBe('-_8');
    expect(new Uint8Array(fromBase64url('-_8'))).toEqual(bytes(0xfb, 0xff));
  });
  it("reads only a view's own bytes", () => {
    const view = new Uint8Array([1, 2, 3, 4]).subarray(1, 3);
    expect(toBase64url(view)).toBe(toBase64url(bytes(2, 3)));
  });
});

describe('options from the API', () => {
  it('turns registration ids and the challenge into bytes', () => {
    const options = creationOptions({
      challenge: 'AQID',
      rp: { id: 'setups.bike', name: 'Setups.Bike' },
      user: { id: 'BAU', name: 'a@b.c', displayName: 'Ann' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      excludeCredentials: [{ id: 'Bg', type: 'public-key', transports: ['internal'] }],
    });
    expect(new Uint8Array(options.challenge as ArrayBuffer)).toEqual(bytes(1, 2, 3));
    expect(new Uint8Array(options.user.id as ArrayBuffer)).toEqual(bytes(4, 5));
    expect(options.user.displayName).toBe('Ann');
    const [excluded] = options.excludeCredentials!;
    expect(new Uint8Array(excluded.id as ArrayBuffer)).toEqual(bytes(6));
    expect(excluded.transports).toEqual(['internal']);
  });
  it('turns sign-in options into bytes, with no accounts listed', () => {
    const options = requestOptions({ challenge: 'AQID', rpId: 'setups.bike', userVerification: 'preferred' });
    expect(new Uint8Array(options.challenge as ArrayBuffer)).toEqual(bytes(1, 2, 3));
    expect(options.rpId).toBe('setups.bike');
    expect(options.allowCredentials).toEqual([]);
  });
});

describe('credentialJson', () => {
  const base = {
    id: 'Bg', rawId: bytes(6).buffer, type: 'public-key', authenticatorAttachment: 'platform',
    getClientExtensionResults: () => ({}),
  };
  it('encodes a new passkey with its transports', () => {
    const json = credentialJson({
      ...base,
      response: { clientDataJSON: bytes(1).buffer, attestationObject: bytes(2).buffer, getTransports: () => ['internal', 'hybrid'] },
    } as unknown as PublicKeyCredential);
    expect(json).toEqual({
      id: 'Bg', rawId: 'Bg', type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
      response: { clientDataJSON: 'AQ', attestationObject: 'Ag', transports: ['internal', 'hybrid'] },
    });
  });
  it('encodes a sign-in with its user handle', () => {
    const json = credentialJson({
      ...base,
      response: { clientDataJSON: bytes(1).buffer, authenticatorData: bytes(2).buffer, signature: bytes(3).buffer, userHandle: bytes(4).buffer },
    } as unknown as PublicKeyCredential);
    expect(json.response).toEqual({ clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: 'Aw', userHandle: 'BA' });
  });
  it("uses the browser's own toJSON when there is one", () => {
    const own = { id: 'x' };
    expect(credentialJson({ toJSON: () => own } as unknown as PublicKeyCredential)).toBe(own);
  });
});

describe('device names', () => {
  it('names the device and browser that made the passkey', () => {
    expect(deviceName(IPHONE, 5)).toBe('iPhone (Safari)');
    expect(deviceName(IPHONE_CHROME, 5)).toBe('iPhone (Chrome)');
    expect(deviceName(MAC, 5)).toBe('iPad (Safari)'); // iPadOS says it's a Mac, with touch
    expect(deviceName(MAC, 0)).toBe('Mac (Safari)');
    expect(deviceName(PIXEL, 5)).toBe('Android (Chrome)');
    expect(deviceName(WINDOWS_EDGE, 0)).toBe('Windows (Edge)');
    expect(deviceName(WINDOWS_FIREFOX, 0)).toBe('Windows (Firefox)');
    expect(deviceName('Something new', 0)).toBe('Passkey');
  });
  it('says what unlocks it', () => {
    expect(unlockName(IPHONE, 5)).toBe('Face ID');
    expect(unlockName(MAC, 0)).toBe('Touch ID');
    expect(unlockName(WINDOWS_EDGE, 0)).toBe('Windows Hello');
    expect(unlockName(PIXEL, 5)).toBe('your fingerprint');
    expect(unlockName('Something new', 0)).toBe('your screen lock');
  });
});

describe('errors', () => {
  it('treats cancelling as not an error', () => {
    expect(wasCancelled(new DOMException('', 'NotAllowedError'))).toBe(true);
    expect(wasCancelled(new DOMException('', 'AbortError'))).toBe(true);
    expect(wasCancelled(new DOMException('', 'InvalidStateError'))).toBe(false);
    expect(wasCancelled(new Error('boom'))).toBe(false);
  });
  it('explains a device that already has one', () => {
    expect(passkeyMessage(new DOMException('', 'InvalidStateError'))).toMatch(/already has a passkey/);
  });
});

describe('the offer', () => {
  beforeEach(() => localStorage.clear());
  it('is remembered as turned down on this device', () => {
    expect(offerDismissed()).toBe(false);
    dismissOffer();
    expect(offerDismissed()).toBe(true);
  });
});

describe('signInWithPasskey when the browser refuses', () => {
  const notSupported = new DOMException("Resident credentials or empty 'allowCredentials' lists are not supported at this time.", 'NotSupportedError');
  beforeEach(() => {
    (global as any).fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ challenge: 'AQID', rpId: 'setups.bike' }) }));
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: vi.fn(async () => { throw notSupported; }) } });
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    delete (global as any).fetch;
    delete (navigator as any).credentials;
    vi.restoreAllMocks();
  });
  it('stays quiet for the email field autofill, which nobody asked for', async () => {
    await expect(signInWithPasskey({ conditional: true })).resolves.toBeNull();
  });
  it('still reports it when the button was pressed', async () => {
    await expect(signInWithPasskey()).rejects.toThrow(/not supported/);
  });
});
