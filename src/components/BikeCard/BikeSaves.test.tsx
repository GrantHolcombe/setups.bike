import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { AppContext, AppContent } from '../../App';
import BikeCard from './BikeCard';
import { SAVE_DELAY_MS, SAVED_SHOWN_MS } from './useBikeSaver';


const bike: any = {
  bike_id: 7, brand: 'Giant', model: 'Trance', front_tire: 20, rear_tire: 22, front_sus_pressure: 97,
  rear_sus_pressure: 195, front_tokens: 2, rear_tokens: 1, front_sus_comp_count: 0, rear_sus_comp_count: 0,
  front_sus_rebound_count: 0, rear_sus_rebound_count: 0,
};

const ctx = (): AppContent => ({
  loading: false, setLoading: vi.fn(), token: 'tok', refreshBikes: vi.fn(),
  account: { plan: 'free', billingEnabled: true } as any, refreshAccount: vi.fn(), openUpgrade: vi.fn(),
  manageBilling: vi.fn(), setups: [], refreshSetups: vi.fn(), shares: [], refreshShares: vi.fn(), sessionExpired: vi.fn(),
});

let calls: any[] = [];
let failNext = 0;
let failStatus = 500;
beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  failNext = 0;
  (global as any).fetch = vi.fn(async (_url: string, init: any) => {
    calls.push(JSON.parse(init.body));
    if (failNext > 0) { failNext--; return { ok: false, status: failStatus, json: async () => ({}) }; }
    return { ok: true, status: 200, json: async () => ({}) };
  });
});
// unmount first: a card flushes pending saves with fetch when it unmounts (Vitest runs this hook
// before Testing Library's own cleanup, Jest ran it after)
afterEach(() => { cleanup(); vi.useRealTimers(); delete (global as any).fetch; });

// run the save timer, then let the (mocked) request resolve
const settle = async () => {
  await act(async () => {
    vi.advanceTimersByTime(SAVE_DELAY_MS + 50);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
};
// let a request that went out at once (Retry) resolve. Not waitFor/findBy: their polling timer is
// faked here, and under React 19 the update only lands inside act, so they never saw it.
const flush = async () => {
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
};
const renderCard = () => render(<AppContext.Provider value={ctx()}><BikeCard thisBike={bike} /></AppContext.Provider>);

test('loading a bike sends no saves', async () => {
  renderCard();
  await settle();
  expect(calls).toHaveLength(0);
});

test('three quick token clicks become one save with only that field', async () => {
  renderCard();
  const add = screen.getAllByLabelText('Add a token')[0];
  fireEvent.click(add); fireEvent.click(add); fireEvent.click(add);
  expect(screen.getByText('Saving…')).toBeTruthy();
  await settle();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toEqual({ bike_id: 7, token: 'tok', front_tokens: 5 });
  expect(screen.getByText('Saved')).toBeTruthy();
});

test('"Saved" goes away after a moment', async () => {
  renderCard();
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await settle();
  expect(screen.getByText('Saved')).toBeTruthy();
  await act(async () => { vi.advanceTimersByTime(SAVED_SHOWN_MS + 50); });
  expect(screen.queryByText('Saved')).toBeNull();
});

test('"Saved" clears when you move into another field', async () => {
  renderCard();
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await settle();
  expect(screen.getByText('Saved')).toBeTruthy();
  fireEvent.focus(screen.getAllByRole('spinbutton')[0]);
  expect(screen.queryByText('Saved')).toBeNull();
});

test('an error stays up until retried', async () => {
  renderCard();
  failNext = 1;
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await settle();
  fireEvent.focus(screen.getAllByRole('spinbutton')[0]);
  await act(async () => { vi.advanceTimersByTime(SAVED_SHOWN_MS * 3); });
  expect(screen.getByText(/Couldn't save/)).toBeTruthy();
});

test('changes to different fields in a burst are merged', async () => {
  renderCard();
  fireEvent.click(screen.getAllByLabelText('Add a token')[1]);
  const fork = screen.getAllByRole('spinbutton').find((i) => (i as HTMLInputElement).name === 'front_sus_pressure')!;
  fireEvent.focus(fork);
  fireEvent.change(fork, { target: { value: '101' } });
  fireEvent.blur(fork);
  await settle();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ rear_tokens: 2, front_sus_pressure: 101 });
});

test('leaving a field without changing it saves nothing', async () => {
  renderCard();
  const tire = screen.getAllByRole('spinbutton').find((i) => (i as HTMLInputElement).name === 'front_tire')!;
  fireEvent.focus(tire);
  fireEvent.blur(tire);
  await settle();
  expect(calls).toHaveLength(0);
});

test('a failed save shows Retry and keeps the change', async () => {
  renderCard();
  failNext = 1;
  fireEvent.click(screen.getAllByLabelText('Remove a token')[0]);
  await settle();
  expect(screen.getByText(/Couldn't save/)).toBeTruthy();
  fireEvent.click(screen.getByText('Retry'));
  await flush();
  expect(screen.getByText('Saved')).toBeTruthy();
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ front_tokens: 1 });
});

test('the field whose save failed is outlined until a save works', async () => {
  renderCard();
  failNext = 1;
  const fork = screen.getAllByRole('spinbutton').find((i) => (i as HTMLInputElement).name === 'front_sus_pressure')!;
  const tire = screen.getAllByRole('spinbutton').find((i) => (i as HTMLInputElement).name === 'front_tire')!;
  fireEvent.focus(fork);
  fireEvent.change(fork, { target: { value: '110' } });
  fireEvent.blur(fork);
  await settle();
  expect(fork.className).toContain('saveFailed');
  expect(fork.getAttribute('aria-invalid')).toBe('true');
  expect(tire.className).not.toContain('saveFailed');
  fireEvent.click(screen.getByText('Retry'));
  await flush();
  expect(fork.className).not.toContain('saveFailed');
});

test('a failed token save outlines the token counter', async () => {
  renderCard();
  failNext = 1;
  fireEvent.click(screen.getAllByLabelText('Add a token')[1]);
  await settle();
  const [front, rear] = screen.getAllByRole('group', { name: 'Token count' });
  expect(front.className).not.toContain('saveFailed');
  expect(rear.className).toContain('saveFailed');
});

test('pending changes are sent when the card goes away', async () => {
  const view = renderCard();
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  view.unmount();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ front_tokens: 3 });
});

test('the token count follows a reloaded bike (an applied setup)', async () => {
  const view = renderCard();
  expect(screen.getAllByText(/Token Count/)[0].textContent).toContain('(2)');
  view.rerender(<AppContext.Provider value={ctx()}><BikeCard thisBike={{ ...bike, front_tokens: 4 }} /></AppContext.Provider>);
  expect(screen.getAllByText(/Token Count/)[0].textContent).toContain('(4)');
  await settle();
  expect(calls).toHaveLength(0);
});

const spin = (name: string) => screen.getAllByRole('spinbutton').find((i) => (i as HTMLInputElement).name === name) as HTMLInputElement;
const hidePage = async () => {
  const spy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await flush();
  spy.mockRestore();
};

test('a save on page hide that fails keeps the change and offers Retry', async () => {
  renderCard();
  failNext = 1;
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await hidePage();
  expect(calls).toHaveLength(1);
  expect(screen.getByText(/Couldn't save/)).toBeTruthy();
  fireEvent.click(screen.getByText('Retry'));
  await flush();
  expect(calls[1]).toMatchObject({ front_tokens: 3 });
  expect(screen.getByText('Saved')).toBeTruthy();
});

test('a garage reload while a save is in flight keeps the new value', async () => {
  let answer!: (r: any) => void;
  (global as any).fetch = vi.fn(() => new Promise((r) => { answer = r; }));
  const view = renderCard();
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await settle();
  view.rerender(<AppContext.Provider value={ctx()}><BikeCard thisBike={{ ...bike }} /></AppContext.Provider>);
  expect(screen.getAllByText(/Token Count/)[0].textContent).toContain('(3)');
  answer({ ok: true, status: 200, json: async () => ({}) });
  await flush();
  expect(screen.getByText('Saved')).toBeTruthy();
});

test('a garage asked for before a save keeps the saved value; one asked for after it wins', async () => {
  const view = renderCard();
  const asked = Date.now();
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await settle();
  const reload = (bikesAsOf: number) =>
    view.rerender(<AppContext.Provider value={{ ...ctx(), bikesAsOf }}><BikeCard thisBike={{ ...bike }} /></AppContext.Provider>);
  reload(asked);
  expect(screen.getAllByText(/Token Count/)[0].textContent).toContain('(3)');
  reload(Date.now() + 1);
  expect(screen.getAllByText(/Token Count/)[0].textContent).toContain('(2)');
});

test('an expired session asks to sign in, then the new token sends the edit', async () => {
  const c = ctx();
  const card = (value: AppContent) => <AppContext.Provider value={value}><BikeCard thisBike={bike} /></AppContext.Provider>;
  const view = render(card(c));
  failNext = 1; failStatus = 401;
  fireEvent.click(screen.getAllByLabelText('Add a token')[0]);
  await settle();
  expect(c.sessionExpired).toHaveBeenCalledTimes(1);
  view.rerender(card({ ...c, token: 'new' }));
  await flush();
  expect(calls[1]).toEqual({ bike_id: 7, token: 'new', front_tokens: 3 });
  expect(screen.getByText('Saved')).toBeTruthy();
});

const pro = (): AppContent => ({ ...ctx(), account: { plan: 'pro', billingEnabled: true } as any });
const openSaveDialog = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save this setup' }));
  fireEvent.click(screen.getByText(/Save current settings as new setup/));
  const name = screen.getByLabelText('Setup name');
  fireEvent.change(name, { target: { value: 'Race' } });
  return name;
};

test('a setup is not saved while the bike\'s own changes can\'t be', async () => {
  render(<AppContext.Provider value={pro()}><BikeCard thisBike={bike} /></AppContext.Provider>);
  const fork = spin('front_sus_pressure');
  fireEvent.focus(fork); fireEvent.change(fork, { target: { value: '90' } }); fireEvent.blur(fork);
  failNext = 1;
  fireEvent.keyDown(openSaveDialog(), { key: 'Enter' });
  await flush();
  expect(calls).toHaveLength(1); // the failed updateBike, and no saveSetup after it
  expect(screen.getByText(/aren't saved yet/)).toBeTruthy();
});

test('pressing Enter twice saves a setup once', async () => {
  render(<AppContext.Provider value={pro()}><BikeCard thisBike={bike} /></AppContext.Provider>);
  const name = openSaveDialog();
  fireEvent.keyDown(name, { key: 'Enter' });
  fireEvent.keyDown(name, { key: 'Enter' });
  await flush();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ name: 'Race' });
});
