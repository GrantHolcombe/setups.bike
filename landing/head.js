// Runs inline in <head> before anything paints (scripts/build-landing.js copies it into
// index.html). Decides between the static landing page and the app shell, so signed-in riders
// never see the landing flash and signed-out visitors see it before any JS loads.
// Adds `in-app` to <html> when there's a usable session (same rule as loadSession in App.tsx:
// a token and a profile, and the token doesn't expire within a minute) or the address is a
// shared setup (?s=) or a Stripe return (?checkout=, ?portal=). No network, never throws.
// Keep it plain ES5: it runs before any polyfill. src/landing.test.ts tests it.
(function (doc, loc, win) {
  function inApp(search, stored, now) {
    if (/[?&](s|checkout|portal)=/.test(search)) return true;
    try {
      var session = JSON.parse(stored || 'null');
      if (!session || !session.token || !session.profile) return false;
      var part = session.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) part += '=';
      var exp = JSON.parse(atob(part)).exp;
      return !!exp && exp * 1000 >= now + 60000;
    } catch (e) {
      return false;
    }
  }
  var stored = null;
  // reading win.localStorage itself throws when site storage is blocked, so it stays inside the try
  try { stored = win.localStorage.getItem('setupsBikeSession'); } catch (e) { /* storage blocked */ }
  if (inApp(loc.search, stored, Date.now())) doc.documentElement.className += ' in-app';
})(document, location, window);
