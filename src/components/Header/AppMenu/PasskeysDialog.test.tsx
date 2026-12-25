import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { AppContext, AppContent } from '../../../App';
import PasskeysDialog from './PasskeysDialog';

const ctx = (): AppContent => ({
  loading: false, setLoading: vi.fn(), token: 'tok', refreshBikes: vi.fn(), account: undefined,
  refreshAccount: vi.fn(), openUpgrade: vi.fn(), manageBilling: vi.fn(), setups: [], refreshSetups: vi.fn(),
  shares: [], refreshShares: vi.fn(), sessionExpired: vi.fn(),
});

let calls: any[] = [];
const mockFetch = (...responses: Array<[number, object]>) => {
  calls = [];
  global.fetch = vi.fn((url: any, init: any) => {
    calls.push(JSON.parse(init.body));
    const [status, body] = responses.shift() || [500, {}];
    return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) } as Response);
  }) as any;
};

const PHONE = { id: '7', name: 'iPhone (Safari)', createdAt: '2026-12-01T10:00:00Z', lastUsedAt: null, backedUp: true };
const open = () => render(<AppContext.Provider value={ctx()}><PasskeysDialog open onClose={vi.fn()} /></AppContext.Provider>);

test('Passkeys: lists them, renames one, and removes it after confirming', async () => {
  mockFetch([200, { passkeys: [PHONE] }], [200, { passkey: { ...PHONE, name: 'Trail phone' } }], [200, { removed: true }]);
  open();
  const list = await screen.findByRole('list', { name: 'Your passkeys' });
  expect(within(list).getByText('iPhone (Safari)')).toBeTruthy();
  expect(within(list).getByText(/not used yet/)).toBeTruthy();
  expect(calls[0]).toEqual({ action: 'passkeyList', token: 'tok' });

  fireEvent.click(screen.getByRole('button', { name: 'Rename iPhone (Safari)' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Trail phone' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Trail phone');
  expect(calls[1]).toEqual({ action: 'passkeyRename', token: 'tok', id: '7', name: 'Trail phone' });

  fireEvent.click(await screen.findByRole('button', { name: 'Remove Trail phone' }));
  const confirm = await screen.findByRole('dialog', { name: 'Remove passkey?' });
  expect(confirm.textContent).toMatch(/Trail phone stops working for Setups.Bike/);
  fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
  await screen.findByText('No passkeys yet.');
  expect(calls[2]).toEqual({ action: 'passkeyRemove', token: 'tok', id: '7' });
});

test('Passkeys: Add is off at the limit of 10', async () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ ...PHONE, id: String(i), name: `Key ${i}` }));
  mockFetch([200, { passkeys: ten }]);
  open();
  await screen.findByText('Key 9');
  expect((screen.getByRole('button', { name: 'Add a passkey' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/10 passkeys is the most/)).toBeTruthy();
});

test('Passkeys: a rename to nothing is refused before saving', async () => {
  mockFetch([200, { passkeys: [PHONE] }]);
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Rename iPhone (Safari)' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(calls).toHaveLength(1));
});
