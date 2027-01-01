import * as React from 'react';
import { ApiError, post } from '../../billing';
import { saveBikeChanges } from '../../savedGarage';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type Changes = Record<string, number>;

export const SAVE_DELAY_MS = 700;
// how long "Saved" stays up
export const SAVED_SHOWN_MS = 2000;

const isEmpty = (c: Changes) => Object.keys(c).length === 0;

// Batches a bike's setting changes into one updateBike call. Changes are merged and sent
// SAVE_DELAY_MS after the last one, only the changed fields go out (the Lambda leaves the
// rest alone), and saves run one at a time so they arrive in order. A failed save keeps its
// changes for the next try. Anything still pending is sent when the card goes away or the
// page is hidden. onExpired: the token was refused; the changes wait for a new one.
export default function useBikeSaver(bikeId: number, token: string, onExpired?: () => void) {
  // changes not sent yet, and the ones in requests that haven't been answered (oldest first)
  const pending = React.useRef<Changes>({});
  const inFlight = React.useRef<Changes[]>([]);
  // saved in the last minute, and when
  const recent = React.useRef<{ at: number; changes: Changes }[]>([]);
  const timer = React.useRef<number | undefined>(undefined);
  // the last save in the queue; resolves to whether everything up to it was saved
  const chain = React.useRef<Promise<boolean>>(Promise.resolve(true));
  const mounted = React.useRef(false);
  const latest = React.useRef({ token, onExpired });
  const [state, setState] = React.useState<SaveState>('idle');
  // fields whose last save failed, so the card can outline them in red
  const [failed, setFailed] = React.useState<string[]>([]);

  // "Saved" clears itself after a moment (but never hides "Saving" or an error)
  React.useEffect(() => {
    if (state !== 'saved') return;
    const t = window.setTimeout(() => setState((s) => (s === 'saved' ? 'idle' : s)), SAVED_SHOWN_MS);
    return () => window.clearTimeout(t);
  }, [state]);

  // Clears "Saved" right away, e.g. when the rider moves to another field.
  const dismiss = React.useCallback(() => setState((s) => (s === 'saved' ? 'idle' : s)), []);

  // Takes everything pending and sends it now. keepalive lets the request finish after the page
  // goes away.
  const request = React.useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const changes = pending.current;
    if (isEmpty(changes)) return true;
    pending.current = {};
    inFlight.current.push(changes);
    setState('saving');
    const { token: sentWith } = latest.current;
    try {
      await post('updateBike', { token: sentWith, bike_id: bikeId, ...changes }, { keepalive: true });
      saveBikeChanges(sentWith, bikeId, changes);
      const at = Date.now();
      recent.current = [...recent.current.filter((r) => r.at > at - 60_000), { at, changes }];
      setFailed((f) => f.filter((k) => !(k in changes)));
      if (isEmpty(pending.current)) setState('saved');
      return true;
    } catch (err) {
      console.warn(err);
      // keep the failed changes, under anything newer
      pending.current = { ...changes, ...pending.current };
      setFailed((f) => Array.from(new Set([...f, ...Object.keys(changes)])));
      setState('error');
      if (mounted.current && err instanceof ApiError && err.status === 401) latest.current.onExpired?.();
      return false;
    } finally {
      inFlight.current = inFlight.current.filter((c) => c !== changes);
    }
  }, [bikeId]);

  // Sends behind any save already in flight, so the server sees changes in order.
  const send = React.useCallback((): Promise<boolean> => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    chain.current = chain.current.then(request);
    return chain.current;
  }, [request]);

  const queue = React.useCallback((changes: Changes) => {
    pending.current = { ...pending.current, ...changes };
    setState('saving');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(send, SAVE_DELAY_MS);
  }, [send]);

  // Sends anything pending now and waits for it (before applying a setup, for example). Rejects if
  // it couldn't be saved: what comes next would work from the old settings.
  const flush = React.useCallback(async (): Promise<void> => {
    if (!(await send())) {
      throw new Error("Your latest changes to this bike aren't saved yet. Check your connection, press Retry on the card, then try again.");
    }
  }, [send]);

  const retry = React.useCallback(() => { send(); }, [send]);

  // The edits a garage asked for at `asOf` may not have, so a reload doesn't wipe them from the
  // card: those still waiting to be saved, and those saved after it was asked for.
  const unsaved = React.useCallback((asOf = Infinity): Changes => Object.assign({},
    ...recent.current.filter((r) => r.at >= asOf).map((r) => r.changes), ...inFlight.current, pending.current), []);

  // Signed in again after the session expired: send what was waiting.
  React.useEffect(() => {
    const renewed = latest.current.token !== token;
    latest.current = { token, onExpired };
    if (renewed && token && !isEmpty(pending.current)) send();
  }, [token, onExpired, send]);

  // Last chance when leaving. There may be no time to wait for a save in flight, so this one goes
  // out beside it; later saves still wait for both.
  React.useEffect(() => {
    mounted.current = true;
    const sendNow = () => {
      if (isEmpty(pending.current)) return;
      const before = chain.current;
      const last = request();
      chain.current = before.then(() => last);
    };
    const onHide = () => { if (document.visibilityState === 'hidden') sendNow(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', sendNow);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', sendNow);
      mounted.current = false;
      sendNow();
    };
  }, [request]);

  return { queue, flush, retry, unsaved, dismiss, state, failed };
}
