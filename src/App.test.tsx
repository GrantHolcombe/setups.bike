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
    localStorage.clear();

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
    localStorage.clear();

    answers.account = () => [500, {}];
    await open();
    expect(await screen.findByText('Trance')).toBeTruthy();
  });

  describe("last visit's garage", () => {
    const tire = () => (document.querySelector('input[name="front_tire"]') as HTMLInputElement)?.value;
    const kept = () => JSON.parse(localStorage.getItem('setupsBikeGarage') || 'null');
    const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
    const keep = (over = {}) => localStorage.setItem('setupsBikeGarage', JSON.stringify({
      v: 1, userId: 9, bikes: [{ ...bike, front_tire: 25 }], account, setups: [], shares: [], ...over,
    }));
    const gate = () => { let open!: () => void; const held = new Promise<void>((r) => { open = r; }); return { held, open }; };
    beforeEach(() => {
      answers = {
        getBikes: () => [200, [{ ...bike, front_tire: 28 }]], account: () => [200, account],
        sharedSetups: () => [200, { shares: [] }], bikeSetups: () => [200, { setups: [] }],
      };
    });

    test('shows at once with its Pro rows and no spinner, then the current one replaces it', async () => {
      keep();
      const { held, open: release } = gate();
      await open(() => held);
      expect(tire()).toBe('25');
      expect(screen.getByRole('button', { name: 'Log ride' })).toBeTruthy();
      expect(screen.queryByLabelText('Loading')).toBeNull();
      release();
      await wait();
      expect(tire()).toBe('28');
      expect(kept().bikes[0].front_tire).toBe(28);
      expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    });

    test("another rider's copy is never shown", async () => {
      keep({ userId: 8 });
      await open((path) => (path === 'getBikes' ? new Promise(() => {}) : undefined));
      expect(tire()).toBeUndefined();
      expect(screen.getByText('Opening your garage…')).toBeTruthy();
    });

    test('a setting changed before the current garage arrives is saved and kept, here and for next time', async () => {
      keep();
      const { held, open: release } = gate();
      await open((path) => (path === 'getBikes' ? held : undefined));
      const input = document.querySelector('input[name="front_tire"]')!;
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '31' } });
      fireEvent.blur(input);
      await wait(900);
      expect(kept().bikes[0].front_tire).toBe(31);
      release();
      await wait();
      expect(tire()).toBe('31');
      expect(kept().bikes[0].front_tire).toBe(31);
    });

    test('offline it stays, says so, and refreshes when back online', async () => {
      keep();
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const current = answers.getBikes;
      answers.getBikes = answers.account = () => { throw new TypeError('Failed to fetch'); };
      await open();
      expect(await screen.findByText(/settings from your last visit/)).toBeTruthy();
      expect(tire()).toBe('25');
      answers.getBikes = current;
      answers.account = () => [200, account];
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      await wait();
      expect(tire()).toBe('28');
      online.mockRestore();
    });

    test('a refresh that fails says the settings are old and offers Retry', async () => {
      keep();
      const current = answers.getBikes;
      answers.getBikes = () => [500, {}];
      await open();
      expect(await screen.findByText(/Couldn't refresh your garage/)).toBeTruthy();
      expect(tire()).toBe('25');
      answers.getBikes = current;
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await wait();
      expect(tire()).toBe('28');
    });

    test('a slow first answer does not replace a newer one', async () => {
      keep();
      const { held, open: release } = gate();
      let asked = 0;
      await open((path) => (path === 'getBikes' && ++asked === 1 ? held : undefined));
      fireEvent(window, new Event('offline'));
      fireEvent(window, new Event('online'));
      await wait();
      expect(tire()).toBe('28');
      answers.getBikes = () => [200, [{ ...bike, front_tire: 10 }]];
      release();
      await wait();
      expect(asked).toBe(2);
      expect(tire()).toBe('28');
      expect(kept().bikes[0].front_tire).toBe(28);
    });

    test('logging out removes it, and an answer that arrives later does not bring it back', async () => {
      keep();
      const { held, open: release } = gate();
      await open((path) => (path === 'getBikes' ? held : undefined));
      await wait();
      fireEvent.click(screen.getByRole('button', { name: 'Bike menu' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /log ?out/i }));
      expect(kept()).toBeNull();
      release();
      await wait();
      expect(kept()).toBeNull();
      expect(tire()).toBeUndefined();
    });

    test('a refused sign-in removes it', async () => {
      keep();
      answers.getBikes = answers.account = () => [401, {}];
      await open();
      await wait();
      expect(kept()).toBeNull();
      expect(tire()).toBeUndefined();
    });

    test('the news question waits for the current account', async () => {
      keep({ account: { ...account, marketingEmails: null } });
      const { held, open: release } = gate();
      await open((path) => (path === 'account' ? held : undefined));
      await wait(100);
      expect(screen.queryByText(/Want news from/)).toBeNull();
      release();
      await wait(100);
      expect(screen.queryByText(/Want news from/)).toBeNull();
    });
  });

  test('the bike menu is a labelled button', async () => {
    answers = { getBikes: () => [200, []], account: () => [200, account] };
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Bike menu' }));
    expect(screen.getByRole('menu', { name: 'Bike menu' })).toBeTruthy();
  });
});
