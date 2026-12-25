import type { Mock } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SignInDialog from './SignInDialog';
import NameDialog from './NameDialog';
import CodeInput from './CodeInput';

const box = (n: number) => screen.getByLabelText(`Digit ${n} of 6`) as HTMLInputElement;
const paste = (el: HTMLElement, text: string) => fireEvent.paste(el, { clipboardData: { getData: () => text } });

// A token the app can decode: {"app_user_id":9,"first_name":"","last_name":"","email_address":"r@x.co"}
const TOKEN = 'h.' + btoa(JSON.stringify({ app_user_id: 9, first_name: '', last_name: '', email_address: 'r@x.co' })) + '.s';

const reply = (status: number, body: object) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) } as Response);
let calls: any[] = [];
const mockFetch = (...responses: Array<[number, object]>) => {
  calls = [];
  global.fetch = vi.fn((url: any, init: any) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    const [status, body] = responses.shift() || [500, {}];
    return reply(status, body);
  }) as any;
};

const props = () => ({ open: true, onClose: vi.fn(), onGoogle: vi.fn(), onSignedIn: vi.fn(), signupSource: { utm_source: 'sticker' } });

test('Sign in: Continue with Google starts Google, and is not a cancel (which drops a pending copy)', () => {
  const p = props();
  render(<SignInDialog {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
  expect(p.onClose).not.toHaveBeenCalled();
  expect(p.onGoogle).toHaveBeenCalled();
});

test('Sign in: email, code, signed in (with the signup source)', async () => {
  const p = props();
  mockFetch([200, { sent: true }], [200, { token: TOKEN, isNew: true }]);
  render(<SignInDialog {...p} />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: ' r@x.co ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
  await screen.findByRole('heading', { name: 'Check your email' });
  expect(calls[0].body).toEqual({ provider: 'email', action: 'requestCode', email: 'r@x.co' });
  expect(screen.getByText('r@x.co')).toBeTruthy();

  // pasting the whole code signs in straight away
  paste(box(1), '123 456');
  await waitFor(() => expect(p.onSignedIn).toHaveBeenCalledWith(TOKEN, true, 'email'));
  expect(calls[1].body).toEqual({ provider: 'email', email: 'r@x.co', code: '123456', utm_source: 'sticker' });
});

test('Sign in: after an email sign-in, reopening the dialog (after logout) works again', async () => {
  const p = props();
  mockFetch([200, { sent: true }], [200, { token: TOKEN, isNew: false }]);
  const { rerender } = render(<SignInDialog {...p} />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'r@x.co' } });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
  await screen.findByLabelText('Digit 1 of 6');
  paste(box(1), '123456');
  await waitFor(() => expect(p.onSignedIn).toHaveBeenCalled());
  // the app closes it on sign-in, and opens it again after a logout (it stays mounted in between)
  rerender(<SignInDialog {...p} open={false} />);
  rerender(<SignInDialog {...p} open />);
  const email = screen.getByLabelText('Email') as HTMLInputElement;
  expect(email.disabled).toBe(false);
  expect(email.value).toBe('');
  expect((screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'Email me a code' }) as HTMLButtonElement).disabled).toBe(false);
});

test('Sign in: a bad address is caught before sending; a wrong code says so', async () => {
  const p = props();
  mockFetch([200, { sent: true }], [401, { error: 'Sign-in could not be verified' }]);
  render(<SignInDialog {...p} />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'nope' } });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
  expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
  expect(calls.length).toBe(0);

  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'r@x.co' } });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
  await screen.findByLabelText('Digit 1 of 6');
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(screen.getByText('Enter the 6-digit code from the email.')).toBeTruthy();
  paste(box(1), '000000');
  await screen.findByText(/That code didn't work/);
  expect(p.onSignedIn).not.toHaveBeenCalled();
});

test('Sign in: too many codes shows the server message', async () => {
  mockFetch([429, { error: 'Too many codes requested. Wait a few minutes and try again.' }]);
  render(<SignInDialog {...props()} />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'r@x.co' } });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
  await screen.findByText(/Too many codes requested/);
});

test('Name: saving returns the new token; blank first name is refused', async () => {
  const onSaved = vi.fn();
  mockFetch([200, { token: 'new-token' }]);
  render(<NameDialog open token={TOKEN} onSaved={onSaved} onSkip={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(screen.getByText('Enter your first name.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Casey' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith('new-token'));
  expect(calls[0].body).toEqual({ action: 'setName', token: TOKEN, firstName: 'Casey', lastName: '' });
});

describe('CodeInput: six boxes', () => {
  const setup = () => {
    const onChange = vi.fn(); const onComplete = vi.fn();
    render(<CodeInput onChange={onChange} onComplete={onComplete} />);
    return { onChange, onComplete };
  };

  test('typing fills one box at a time, moves along, and completes on the sixth', () => {
    const { onComplete } = setup();
    expect(document.activeElement).toBe(box(1));
    '482915'.split('').forEach((d, i) => fireEvent.change(box(i + 1), { target: { value: d } }));
    expect([1, 2, 3, 4, 5, 6].map((n) => box(n).value).join('')).toBe('482915');
    expect(onComplete).toHaveBeenCalledWith('482915');
  });

  test('a pasted code fills every box, even pasted into a later box or with spaces and dashes', () => {
    const { onComplete } = setup();
    paste(box(4), ' 48-29 15 ');
    expect([1, 2, 3, 4, 5, 6].map((n) => box(n).value).join('')).toBe('482915');
    expect(onComplete).toHaveBeenCalledWith('482915');
    expect(document.activeElement).toBe(box(6));
  });

  test('a phone autofill (whole code arriving in the first box) also fills them all', () => {
    const { onComplete } = setup();
    fireEvent.change(box(1), { target: { value: '482915' } });
    expect(onComplete).toHaveBeenCalledWith('482915');
  });

  test('letters are ignored; a partial paste fills from where it lands', () => {
    const { onChange, onComplete } = setup();
    fireEvent.change(box(1), { target: { value: 'a' } });
    expect(box(1).value).toBe('');
    paste(box(1), '12');
    expect(box(1).value + box(2).value).toBe('12');
    expect(document.activeElement).toBe(box(3));
    expect(onChange).toHaveBeenLastCalledWith('12');
    expect(onComplete).not.toHaveBeenCalled();
  });

  test('Backspace clears the box, then steps back to the previous one', () => {
    const { onChange } = setup();
    paste(box(1), '123');
    fireEvent.keyDown(box(4), { key: 'Backspace' });
    expect(box(3).value).toBe('');
    expect(document.activeElement).toBe(box(3));
    fireEvent.keyDown(box(3), { key: 'Backspace' });
    expect(box(2).value).toBe('');
    expect(onChange).toHaveBeenLastCalledWith('1');
  });
});

describe('Sign in with a passkey', () => {
  const original = { pkc: (window as any).PublicKeyCredential, credentials: (navigator as any).credentials };
  let get: Mock;
  beforeEach(() => {
    // a browser with passkeys but no autofill suggestions, so only the button asks
    (window as any).PublicKeyCredential = Object.assign(function PublicKeyCredential() {}, {
      isConditionalMediationAvailable: async () => false,
    });
    get = vi.fn();
    Object.defineProperty(navigator, 'credentials', { value: { get, create: vi.fn() }, configurable: true });
  });
  afterEach(() => {
    (window as any).PublicKeyCredential = original.pkc;
    Object.defineProperty(navigator, 'credentials', { value: original.credentials, configurable: true });
  });
  const credential = {
    id: 'Bg', rawId: new Uint8Array([6]).buffer, type: 'public-key', authenticatorAttachment: 'platform',
    getClientExtensionResults: () => ({}),
    response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([2]).buffer, signature: new Uint8Array([3]).buffer, userHandle: null },
  };

  test('the button signs in, and the email field offers passkeys too', async () => {
    const p = props();
    mockFetch([200, { challenge: 'AQID', rpId: 'localhost' }], [200, { token: TOKEN, isNew: false }]);
    get.mockResolvedValue(credential);
    render(<SignInDialog {...p} />);
    expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('email webauthn');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
    await waitFor(() => expect(p.onSignedIn).toHaveBeenCalledWith(TOKEN, false, 'passkey'));
    expect(calls[0].body).toEqual({ action: 'passkeySignInOptions' });
    expect(calls[1].body.action).toBe('passkeySignInVerify');
    expect(calls[1].body.credential.id).toBe('Bg');
    expect(get.mock.calls[0][0].mediation).toBeUndefined();
  });

  test('cancelling the browser dialog is quiet; a removed passkey says so', async () => {
    const p = props();
    mockFetch([200, { challenge: 'AQID' }], [200, { challenge: 'AQID' }],
      [404, { error: "That passkey isn't on a Setups.Bike account anymore.", code: 'unknown_passkey' }]);
    get.mockRejectedValueOnce(new DOMException('', 'NotAllowedError')).mockResolvedValueOnce(credential);
    render(<SignInDialog {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Sign in with a passkey' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
    await screen.findByText(/isn't on a Setups.Bike account anymore/);
    expect(p.onSignedIn).not.toHaveBeenCalled();
  });

  test('autofill is offered again after the button is cancelled', async () => {
    (window as any).PublicKeyCredential.isConditionalMediationAvailable = async () => true;
    get.mockImplementation((o: any) => new Promise((_, reject) => {
      if (o.mediation === 'conditional') o.signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
      else reject(new DOMException('', 'NotAllowedError'));
    }));
    mockFetch([200, { challenge: 'AQID' }], [200, { challenge: 'AQID' }], [200, { challenge: 'AQID' }]);
    render(<SignInDialog {...props()} />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    expect(get.mock.calls.map((c) => c[0].mediation)).toEqual(['conditional', undefined, 'conditional']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('autofill: the email field waits for a passkey, and sending a code cancels it quietly', async () => {
    (window as any).PublicKeyCredential.isConditionalMediationAvailable = async () => true;
    let signal: AbortSignal | undefined;
    get.mockImplementation((o: any) => new Promise((_, reject) => {
      signal = o.signal;
      o.signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
    }));
    mockFetch([200, { challenge: 'AQID' }], [200, { sent: true }]);
    render(<SignInDialog {...props()} />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(get.mock.calls[0][0].mediation).toBe('conditional');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'r@x.co' } });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
    await screen.findByLabelText('Digit 1 of 6');
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

test('Sign in: no passkey button where the browser has no passkeys', () => {
  render(<SignInDialog {...props()} />);
  expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
  expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('email');
});

test('Sign in: autofill whose options call fails stays quiet (nobody asked yet)', async () => {
  const pkc = (window as any).PublicKeyCredential;
  (window as any).PublicKeyCredential = Object.assign(function PublicKeyCredential() {}, {
    isConditionalMediationAvailable: async () => true,
  });
  const creds = (navigator as any).credentials;
  Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(), create: vi.fn() }, configurable: true });
  try {
    mockFetch([429, { error: 'Too many sign-in attempts.' }]);
    render(<SignInDialog {...props()} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    (window as any).PublicKeyCredential = pkc;
    Object.defineProperty(navigator, 'credentials', { value: creds, configurable: true });
  }
});
