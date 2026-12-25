import fs from 'fs';
import path from 'path';
import { PRICES } from './billing';
import { isPlainClick, listenForSignIn, syncLanding, takeSignInParam } from './landing';

const root = path.join(__dirname, '..');
const headScript = fs.readFileSync(path.join(root, 'landing', 'head.js'), 'utf8');
const siteConfig = JSON.parse(fs.readFileSync(path.join(root, 'legal', 'site.config.json'), 'utf8'));

// runs landing/head.js the way index.html does, against a fake page; returns <html>'s class
function runHead(search: string, stored: string | null, opts: { storageThrows?: boolean } = {}) {
  const doc = { documentElement: { className: '' } };
  // with site storage blocked, browsers throw on reading window.localStorage, before any getItem
  const win = {
    get localStorage() {
      if (opts.storageThrows) throw new Error('blocked');
      return { getItem: () => stored };
    },
  };
  // the script reads the globals document, location and window.localStorage
  new Function('document', 'location', 'window', headScript)(doc, { search }, win);
  return doc.documentElement.className.trim();
}

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = (exp?: number) => `${b64url({ alg: 'HS256' })}.${b64url(exp === undefined ? { app_user_id: 1 } : { app_user_id: 1, exp })}.sig`;
const session = (t: string, profile: object | null = { name: 'Rider' }) => JSON.stringify({ token: t, profile });
const inSeconds = (s: number) => Math.floor(Date.now() / 1000) + s;

describe('head script: landing or app before the first paint', () => {
  test('a fresh session goes straight to the app', () => {
    expect(runHead('', session(token(inSeconds(3600))))).toBe('in-app');
  });
  test('expired, nearly expired, malformed or missing sessions show the landing', () => {
    expect(runHead('', session(token(inSeconds(-10))))).toBe('');
    expect(runHead('', session(token(inSeconds(30))))).toBe(''); // within the minute App.tsx drops
    expect(runHead('', session(token()))).toBe(''); // no exp
    expect(runHead('', session(token(inSeconds(3600)), null))).toBe(''); // no profile
    expect(runHead('', session('not-a-jwt'))).toBe('');
    expect(runHead('', '{broken json')).toBe('');
    expect(runHead('', null)).toBe('');
    expect(runHead('', null, { storageThrows: true })).toBe('');
  });
  test('shared setups and Stripe returns open the app, signed in or not', () => {
    expect(runHead('?s=abc123', null)).toBe('in-app');
    expect(runHead('?s=abc123', null, { storageThrows: true })).toBe('in-app');
    expect(runHead('?utm_source=x&s=abc123', null)).toBe('in-app');
    expect(runHead('?checkout=success', null)).toBe('in-app');
    expect(runHead('?portal=return', null)).toBe('in-app');
    expect(runHead('?signin', null)).toBe('');
    expect(runHead('?utm_source=sticker', null)).toBe('');
  });
});

describe('syncLanding', () => {
  afterEach(() => { document.documentElement.className = ''; });
  test('toggles in-app and scrolls to the top when the landing comes back', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    syncLanding(false);
    expect(document.documentElement.classList.contains('in-app')).toBe(true);
    expect(scrollTo).not.toHaveBeenCalled();
    syncLanding(true);
    expect(document.documentElement.classList.contains('in-app')).toBe(false);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    syncLanding(true); // already showing: no jump
    expect(scrollTo).toHaveBeenCalledTimes(1);
    scrollTo.mockRestore();
  });
});

describe('Clip In links', () => {
  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  test('only plain left clicks are taken over', () => {
    expect(isPlainClick(plain)).toBe(true);
    expect(isPlainClick({ ...plain, button: 1 })).toBe(false);
    expect(isPlainClick({ ...plain, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...plain, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...plain, shiftKey: true })).toBe(false);
    expect(isPlainClick({ ...plain, altKey: true })).toBe(false);
    expect(isPlainClick({ ...plain, defaultPrevented: true })).toBe(false);
  });
  test('a click on a [data-signin] link opens sign-in without following it', () => {
    document.body.innerHTML = '<a href="/?signin" data-signin><span>Clip In</span></a><a href="terms.html">Terms</a>';
    const onSignIn = vi.fn();
    const stop = listenForSignIn(onSignIn);
    const click = (el: Element, init: MouseEventInit = {}) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      el.dispatchEvent(e);
      return e;
    };
    expect(click(document.querySelector('span')!).defaultPrevented).toBe(true);
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(click(document.querySelector('[data-signin]')!, { ctrlKey: true }).defaultPrevented).toBe(false);
    click(document.querySelector('[href="terms.html"]')!);
    expect(onSignIn).toHaveBeenCalledTimes(1);
    stop();
    click(document.querySelector('span')!);
    expect(onSignIn).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '';
  });
  test('?signin is read once and removed, other parameters kept', () => {
    window.history.replaceState(null, '', '/?signin&utm_source=sticker');
    expect(takeSignInParam()).toBe(true);
    expect(window.location.search).toBe('?utm_source=sticker');
    expect(takeSignInParam()).toBe(false);
    window.history.replaceState(null, '', '/');
  });
});

// The landing page and legal pages take their prices from legal/site.config.json; the Go Pro
// dialog uses PRICES. They must agree.
test('PRICES match legal/site.config.json', () => {
  expect(PRICES.month.amount).toBe(siteConfig.proMonthlyPrice);
  expect(PRICES.year.amount).toBe(siteConfig.proYearlyPrice);
});
