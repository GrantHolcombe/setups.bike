// Starts the app (React). The production build puts this inline at the end of index.html in place
// of Vite's own <script> and <link rel="stylesheet"> tags (landing/vite-plugin.mjs, which fills in
// the two file lists). The dev server doesn't use it: there the app's script just loads.
// - In the app (signed in, a shared setup, a Stripe return: html.in-app from landing/head.js) or
//   on /?signin: starts right away.
// - On the landing page: after the page has loaded and the browser is idle, so the app's files
//   don't slow down the first paint. Touching or focusing a Clip In link starts it sooner.
// The app's service worker, install prompt and update notice all still run, just after the paint.
// Keep it plain ES5: it isn't transpiled. src/boot.test.ts tests it.
(function (doc, win, js, css) {
  var started = false;
  var failed = false;
  var clicked = null; // the Clip In link clicked while the app was still loading

  function add(tag, props) {
    var el = doc.createElement(tag);
    for (var k in props) el[k] = props[k];
    doc.head.appendChild(el);
    return el;
  }

  function start() {
    if (started) return;
    started = true;
    var waiting = css.length;
    function run() {
      var script = add('script', { type: 'module', crossOrigin: 'anonymous', src: js });
      // the app can't load: Clip In links go back to being plain links, a clicked one included
      script.onerror = function () {
        failed = true;
        if (!clicked) return;
        clicked.removeAttribute('aria-busy');
        loc.href = clicked.href;
      };
    }
    // the app's CSS first (a failed file doesn't hold the app up), so it never shows unstyled
    function cssDone() { if (--waiting === 0) run(); }
    if (!waiting) return run();
    for (var i = 0; i < css.length; i++) {
      var link = add('link', { rel: 'stylesheet', crossOrigin: 'anonymous' });
      link.onload = link.onerror = cssDone;
      link.href = css[i];
    }
    add('link', { rel: 'modulepreload', crossOrigin: 'anonymous', href: js });
  }

  var loc = win.location;
  // Chrome offers the install once, maybe before the app runs: keep it for src/pwa.ts
  win.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    win.setupsInstallPrompt = e;
  });

  if (/(^| )in-app( |$)/.test(doc.documentElement.className) || /[?&]signin(=|&|$)/.test(loc.search)) {
    // signed-in visits talk to these straight away
    add('link', { rel: 'preconnect', href: 'https://accounts.google.com' });
    add('link', { rel: 'preconnect', href: 'https://l7s3m81i09.execute-api.us-west-1.amazonaws.com', crossOrigin: 'anonymous' });
    return start();
  }

  function signInLink(e) {
    return e.target && e.target.closest && e.target.closest('[data-signin]');
  }
  function warmUp(e) { if (signInLink(e)) start(); }
  doc.addEventListener('pointerdown', warmUp);
  doc.addEventListener('focusin', warmUp);
  // A plain click before the app listens for it (src/landing.ts sets setupsSignInReady): stay on
  // the page, and the app opens sign-in as soon as it's up.
  doc.addEventListener('click', function (e) {
    var link = signInLink(e);
    if (!link || failed || win.setupsSignInReady || e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (clicked) clicked.removeAttribute('aria-busy');
    clicked = link;
    link.setAttribute('aria-busy', 'true'); // shows the tap worked (landing.css) until the app is up
    win.setupsSignInClicked = true;
    start();
  });

  function whenIdle() {
    if (win.requestIdleCallback) win.requestIdleCallback(start, { timeout: 2000 });
    else win.setTimeout(start, 200);
  }
  if (doc.readyState === 'complete') whenIdle();
  else win.addEventListener('load', whenIdle);
})(document, window, /*app-js*/'', /*app-css*/[]);
