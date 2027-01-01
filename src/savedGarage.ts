// The garage as this device last saw it, so the next visit can show it at once (and show it at all
// with no signal) while the current one loads. It belongs to the saved session: it's only read for
// the rider who is signed in, and it's removed when they log out or the session expires.
import { jwtDecode } from 'jwt-decode';
import type { IBike } from './App';
import type { IAccount } from './billing';
import type { IBikeSetup } from './setups';
import type { IShare } from './shares';

export const SESSION_KEY = 'setupsBikeSession';
export const GARAGE_KEY = 'setupsBikeGarage';
// Raise this when a saved copy from an older version of the app can't be used any more.
const VERSION = 1;

export interface ISavedGarage {
  bikes: IBike[];
  account: IAccount;
  setups: IBikeSetup[];
  shares: IShare[];
}
type Stored = Partial<ISavedGarage> & { v: number; userId: number };

const userOf = (token: string): number | undefined => {
  try { return jwtDecode<{ app_user_id?: number }>(token).app_user_id; } catch { return undefined; }
};

const read = (userId: number | undefined): Stored | null => {
  if (userId === undefined) return null;
  try {
    const stored: Stored = JSON.parse(localStorage.getItem(GARAGE_KEY) || 'null');
    return stored?.v === VERSION && stored.userId === userId ? stored : null;
  } catch {
    return null;
  }
};

// Only with the account: Pro adds rows to the cards, and they mustn't appear later and push the
// cards down.
export const loadGarage = (token: string): ISavedGarage | null => {
  const g = read(userOf(token));
  if (!g || !Array.isArray(g.bikes) || !g.account) return null;
  return { bikes: g.bikes, account: g.account, setups: g.setups ?? [], shares: g.shares ?? [] };
};

// Settings saved from the cards in the last minute. A garage asked for before one of them was
// saved doesn't have it yet.
let saves: { at: number; bikeId: number; changes: Record<string, number> }[] = [];

const withChanges = (bikes: IBike[], list: typeof saves): IBike[] =>
  bikes.map((b) => Object.assign({}, b, ...list.filter((s) => s.bikeId === b.bike_id).map((s) => s.changes)));

// Keeps the parts given and leaves the rest. askedAt: when the bikes were asked for.
export const saveGarage = (token: string, parts: Partial<ISavedGarage>, askedAt = Infinity) => {
  const userId = userOf(token);
  if (userId === undefined) return;
  try {
    // logged out, or someone else signed in (maybe in another tab) while this was loading
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!session?.token || userOf(session.token) !== userId) return;
    const next: Stored = { ...read(userId), ...parts, v: VERSION, userId };
    if (parts.bikes) next.bikes = withChanges(parts.bikes, saves.filter((s) => s.at >= askedAt));
    localStorage.setItem(GARAGE_KEY, JSON.stringify(next));
  } catch {
    // storage blocked or full: an old copy is worse than none
    clearGarage();
  }
};

// One bike's settings were saved from its card.
export const saveBikeChanges = (token: string, bikeId: number, changes: Record<string, number>) => {
  const at = Date.now();
  saves = [...saves.filter((s) => s.at > at - 60_000), { at, bikeId, changes }];
  const bikes = read(userOf(token))?.bikes;
  if (bikes) saveGarage(token, { bikes: withChanges(bikes, [{ at, bikeId, changes }]) });
};

export const clearGarage = () => {
  try { localStorage.removeItem(GARAGE_KEY); } catch { /* storage blocked: nothing was kept */ }
};
