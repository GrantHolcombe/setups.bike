import fs from 'fs';
import path from 'path';
import { listenForSignIn } from './landing';
// @ts-expect-error: plain JS, no types
import { landingBoot } from '../landing/vite-plugin.mjs';

// landing/boot.js: when the landing page starts the app
const source = fs.readFileSync(path.join(__dirname, '..', 'landing', 'boot.js'), 'utf8')
  .replace("/*app-js*/''", "'/assets/app.js'")
  .replace('/*app-css*/[]', "['/assets/app.css']");

let readyState: string;
let idle: (() => void) | undefined;
let off: (() => void)[];

function boot(search = '', code = source) {
  const listen = (target: any) => (type: string, fn: any) => {
    target.addEventListener(type, fn);
    off.push(() => target.removeEventListener(type, fn));
  };
  const doc = {
    documentElement: document.documentElement,
    head: document.head,
    createElement: document.createElement.bind(document),
    addEventListener: listen(document),
    get readyState() { return readyState; },
  };
  const win: any = window;
  const fakeWin = new Proxy(win, {
    get: (t, k) => {
      if (k === 'location') return { search, href: '' };
      if (k === 'addEventListener') return listen(window);
      if (k === 'requestIdleCallback') return (fn: () => void) => { idle = fn; };
      return t[k];
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  new Function('document', 'window', code)(doc, fakeWin);
}
const css = () => document.head.querySelector<HTMLLinkElement>('link[rel=stylesheet]');
const app = () => document.head.querySelector('script[src="/assets/app.js"]');

beforeEach(() => {
  off = [];
  idle = undefined;
  readyState = 'loading';
  document.head.innerHTML = '';
  document.documentElement.className = '';
  document.body.innerHTML = '<a href="/?signin" data-signin><span>Clip In</span></a><a href="terms.html">Terms</a>';
});
afterEach(() => {
  off.forEach((f) => f());
  const w = window as any;
  delete w.setupsSignInClicked; delete w.setupsSignInReady; delete w.setupsInstallPrompt;
  document.body.innerHTML = '';
  document.documentElement.className = '';
});

test('on the landing page nothing loads until the page has loaded and the browser is idle', () => {
  boot();
  expect(css()).toBeNull();
  window.dispatchEvent(new Event('load'));
  expect(css()).toBeNull();
  idle!();
  expect(css()!.getAttribute('href')).toBe('/assets/app.css');
  expect(app()).toBeNull(); // the CSS first
  css()!.onload!(new Event('load'));
  expect(app()).not.toBeNull();
});

test('a missing CSS file does not stop the app', () => {
  readyState = 'complete';
  boot();
  idle!();
  (css()!.onerror as any)(new Event('error'));
  expect(app()).not.toBeNull();
});

test('in the app and on /?signin it starts right away', () => {
  boot('?signin&utm_source=sticker');
  expect(css()).not.toBeNull();
  document.head.innerHTML = '';
  document.documentElement.className = 'in-app';
  boot();
  expect(css()).not.toBeNull();
  document.head.innerHTML = '';
  document.documentElement.className = '';
  boot('?utm_source=signin');
  expect(css()).toBeNull();
});

test('touching Clip In starts the app; touching anything else does not', () => {
  boot();
  document.querySelector('[href="terms.html"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(css()).toBeNull();
  document.querySelector('span')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(css()).not.toBeNull();
  idle?.();
  expect(document.head.querySelectorAll('link[rel=stylesheet]')).toHaveLength(1);
});

test('a Clip In click before the app is up opens sign-in once it is', () => {
  boot();
  const click = (init: MouseEventInit = {}) => {
    const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    document.querySelector('span')!.dispatchEvent(e);
    return e;
  };
  // ctrl-click keeps the browser's new tab (jsdom can't navigate, so only the flag matters here)
  expect(click({ ctrlKey: true }).defaultPrevented).toBe(false);
  expect(click().defaultPrevented).toBe(true);
  expect(css()).not.toBeNull();
  const link = document.querySelector('[data-signin]')!;
  expect(link.getAttribute('aria-busy')).toBe('true');

  const onSignIn = vi.fn();
  const stop = listenForSignIn(onSignIn);
  expect(onSignIn).toHaveBeenCalledTimes(1);
  expect(link.hasAttribute('aria-busy')).toBe(false);
  // from here the app handles clicks, once each
  expect(click().defaultPrevented).toBe(true);
  expect(onSignIn).toHaveBeenCalledTimes(2);
  stop();
});

// what ships: the plugin strips the comments, fills in the file lists and inlines the script
test('the script the production build puts in index.html starts the app', () => {
  const page = `<html><head>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-def.css">
  </head><body><div id="root"></div></body></html>`;
  const html: string = landingBoot().transformIndexHtml.handler(page);
  expect(html).not.toMatch(/type="module"|rel="stylesheet"/);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
  boot('?signin', script);
  expect(css()!.getAttribute('href')).toBe('/assets/index-def.css');
  css()!.onload!(new Event('load'));
  expect(document.head.querySelector('script[src="/assets/index-abc.js"]')).not.toBeNull();
});
