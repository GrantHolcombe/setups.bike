// The landing page is plain HTML in index.html (landing/landing.html), outside React, so it shows
// before the app's JS loads. landing/head.js picks landing or app before the first paint by
// putting `in-app` on <html>; once React runs, syncLanding keeps that class right as people sign
// in and out or open and close a shared setup.

const IN_APP = 'in-app';

// show = signed out and no shared setup open
export function syncLanding(show: boolean) {
  const html = document.documentElement;
  const wasShown = !html.classList.contains(IN_APP);
  html.classList.toggle(IN_APP, !show);
  // coming back to the landing (logged out, closed a share): start at the top
  if (show && !wasShown) window.scrollTo(0, 0);
}

// The landing's Clip In links go to /?signin (they work without JS). With the app running, a
// plain click opens the sign-in dialog in place instead; ctrl/cmd/shift/alt and middle clicks
// keep the browser's own behavior (new tab, new window...).
export function isPlainClick(e: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>) {
  return !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

// Calls onSignIn for plain clicks on [data-signin]; returns the cleanup for useEffect
export function listenForSignIn(onSignIn: () => void) {
  const onClick = (e: MouseEvent) => {
    const link = (e.target as Element | null)?.closest?.('[data-signin]');
    if (!link || !isPlainClick(e)) return;
    e.preventDefault();
    onSignIn();
  };
  document.addEventListener('click', onClick);
  // landing/boot.js minds the links until the app is up; a click it caught opens sign-in now
  const w = window as Window & { setupsSignInReady?: boolean, setupsSignInClicked?: boolean };
  w.setupsSignInReady = true;
  document.querySelectorAll('[data-signin][aria-busy]').forEach((el) => el.removeAttribute('aria-busy'));
  if (w.setupsSignInClicked) {
    w.setupsSignInClicked = false;
    onSignIn();
  }
  return () => document.removeEventListener('click', onClick);
}

// ?signin in the address (a Clip In link followed without JS, or shared): read once and tidy it
// away, keeping any other parameters such as utm tags
export function takeSignInParam(): boolean {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('signin')) return false;
  url.searchParams.delete('signin');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  return true;
}
