import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import App from './App';

// The landing page itself is static HTML in index.html (landing/landing.html, tested in
// e2e/landing.spec.ts). Signed out, React shows it and leaves the header and footer to it.
test('signed out, the app shows the static landing page and adds no header or footer of its own', () => {
  document.documentElement.className = 'in-app';
  render(
    <GoogleOAuthProvider clientId='test-client'>
      <App />
    </GoogleOAuthProvider>
  );
  expect(document.documentElement.classList.contains('in-app')).toBe(false);
  expect(screen.queryByRole('img', { name: 'Setups.Bike' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Terms' })).toBeNull();
});

test('Google sign-in that cannot start says so instead of spinning', async () => {
  document.body.insertAdjacentHTML('beforeend', '<a href="/?signin" data-signin>Clip In</a>');
  // jsdom never loads Google's script, the same as a blocker
  render(<GoogleOAuthProvider clientId='test-client'><App /></GoogleOAuthProvider>);
  fireEvent.click(screen.getByText('Clip In'));
  fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));
  expect(await screen.findByText(/Google sign-in didn't work/)).toBeTruthy();
  expect(screen.queryByLabelText('Loading')).toBeNull();
  document.querySelector('[data-signin]')!.remove();
});

describe('signed in', () => {
  const token = 'h.' + btoa(JSON.stringify({ app_user_id: 9, first_name: 'Casey', exp: Math.floor(Date.now() / 1000) + 3600 })) + '.s';
  const bike = { bike_id: 1, brand: 'Giant', model: 'Trance', garage_order: 1 };
  let answers: Record<string, () => [number, unknown]>;
  // App reads the saved session when it's first imported, so each test gets a fresh copy
  const open = async (hold?: (path: string) => Promise<void> | undefined) => {
    localStorage.setItem('setupsBikeSession', JSON.stringify({ token, profile: { name: 'Casey', given_name: 'Casey' } }));
    vi.resetModules();
    global.fetch = vi.fn(async (url: any) => {
      await hold?.(String(url).split('/').pop()!);
      const [status, body] = (answers[String(url).split('/').pop()!] ?? (() => [200, {}]))();
      return { ok: status < 300, status, json: async () => body } as Response;
    }) as any;
    const { default: FreshApp } = await import('./App');
    const google = await import('@react-oauth/google');
    render(<google.GoogleOAuthProvider clientId='test-client'><FreshApp /></google.GoogleOAuthProvider>);
  };
  const account = { plan: 'pro', billingEnabled: true, marketingEmails: true, canAddBike: true };
  afterEach(() => localStorage.clear());

  test('a garage that fails to load stops the spinner and offers Retry', async () => {
    let status = 500;
    answers = { getBikes: () => [status, status === 200 ? [bike] : {}], account: () => [200, { ...account, plan: 'free' }], sharedSetups: () => [200, { shares: [] }] };
    await open();
    expect(screen.getByText('Opening your garage…')).toBeTruthy();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByLabelText('Loading')).toBeNull();
    expect(screen.queryByText("There's nothing here yet!")).toBeNull();
    status = 200;
    fireEvent.click(retry);
    expect(await screen.findByText('Trance')).toBeTruthy();
    // the token is never in an address
    expect((global.fetch as any).mock.calls.filter(([u]: any) => String(u).includes('token='))).toEqual([]);
  });

  test('the garage is requested once at startup, and again when back online if it never loaded', async () => {
    const requests = () => (global.fetch as any).mock.calls.filter(([u]: any) => String(u).endsWith('/getBikes')).length;
    answers = { getBikes: () => [200, [bike]], account: () => [200, { ...account, plan: 'free' }], sharedSetups: () => [200, { shares: [] }] };
    await open();
    await screen.findByText('Trance');
    expect(requests()).toBe(1);
    cleanup();

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    answers.getBikes = () => { throw new TypeError('Failed to fetch'); };
    await open();
    await screen.findByText("Your garage hasn't loaded.");
    expect(requests()).toBe(1);
    answers.getBikes = () => [200, [bike]];
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    expect(await screen.findByText('Trance')).toBeTruthy();
    expect(requests()).toBe(2);
    online.mockRestore();
  });

  test('the garage waits for the account, so Pro rows never push the cards down; but not if it fails', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    answers = { getBikes: () => [200, [bike]], account: () => [200, account], sharedSetups: () => [200, { shares: [] }], bikeSetups: () => [200, { setups: [] }] };
    await open((path) => (path === 'account' ? held : undefined));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByText('Trance')).toBeNull();
    release();
    await screen.findByText('Trance');
    expect(screen.getByRole('button', { name: 'Log ride' })).toBeTruthy();
    cleanup();

    answers.account = () => [500, {}];
    await open();
    expect(await screen.findByText('Trance')).toBeTruthy();
  });

  test('the bike menu is a labelled button', async () => {
    answers = { getBikes: () => [200, []], account: () => [200, account] };
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Bike menu' }));
    expect(screen.getByRole('menu', { name: 'Bike menu' })).toBeTruthy();
  });
});
