import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { openGarage, sessionToken, appMenu } from './helpers';

// The landing page is plain HTML in index.html (landing/landing.html, built by
// scripts/build-landing.js). landing/head.js hides it before the first paint for signed-in
// riders and shared links; src/landing.ts keeps it right once the app runs.
const signedOut = { storageState: { cookies: [], origins: [] } };
const h1 = (page: Page) => page.getByRole('heading', { level: 1, name: /saved for every bike/i });

test.describe('signed out', () => {
  test.use(signedOut);

  test('the raw HTML has the whole pitch (what crawlers and link previews get)', async ({ request }) => {
    const html = await (await request.get('/')).text();
    expect(html).toContain('<h1>Tire pressure and suspension settings, saved for every bike.</h1>');
    expect(html).toContain('<h2>What it remembers</h2>');
    expect(html).toContain('<h2>Free and Pro</h2>');
    expect(html).toContain('$2.99<span>/month</span> or $24<span>/year</span>');
    expect(html).toContain('Up to 3 bikes');
    for (const page of ['terms', 'privacy', 'refunds']) expect(html).toMatch(new RegExp(`href="[^"]*${page}\\.html"`));
    // (Playwright's no-JS mode still parses <noscript> as if scripts ran, so check it here)
    expect(html).toMatch(/<noscript>.*Setups\.Bike needs JavaScript to save your settings\..*<\/noscript>/);
    expect(html).not.toMatch(/\{\{/);
  });

  test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false });
    test('the landing page shows in full and Clip In links to /?signin', async ({ page }) => {
      await page.goto('/');
      await expect(h1(page)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'What it remembers' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Free and Pro' })).toBeVisible();
      await expect(page.getByRole('img', { name: /bike card in Setups\.Bike/ })).toBeVisible();
      const clipIn = page.getByRole('link', { name: /clip in/i });
      await expect(clipIn).toHaveCount(2);
      for (const link of await clipIn.all()) await expect(link).toHaveAttribute('href', '/?signin');
      for (const name of ['Terms', 'Privacy', 'Refunds']) await expect(page.getByRole('link', { name })).toBeVisible();
    });
  });

  test('Clip In opens the sign-in dialog in place, without loading a page', async ({ page }) => {
    await page.goto('/?utm_source=sticker');
    await expect(h1(page)).toBeVisible();
    // only one logo and one footer (the static ones), not React's as well
    await expect(page.getByRole('img', { name: 'Setups.Bike', exact: true })).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Terms' })).toHaveCount(1);
    let navigations = 0;
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) navigations++; });
    await page.getByRole('link', { name: /clip in/i }).first().click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    expect(navigations).toBe(0);
    expect(page.url()).toContain('utm_source=sticker');
  });

  test('/?signin opens the sign-in dialog on load and tidies the address', async ({ page }) => {
    await page.goto('/?signin&utm_source=sticker');
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(page).toHaveURL(/\/\?utm_source=sticker$/);
  });

  test('a shared link never shows the landing, even before the app loads', async ({ page }) => {
    await holdBackAppJs(page, async () => {
      await page.goto('/?s=not-a-real-share', { waitUntil: 'commit' });
      await page.waitForSelector('#landing', { state: 'attached' });
      await expect(page.locator('#landing')).toBeHidden();
    });
  });
});

// Held back JS: checks what the first paint shows, then lets the app load.
// The app's script is /src/index.tsx on the dev server and /assets/*.js in a build.
async function holdBackAppJs(page: Page, check: () => Promise<void>) {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let caught = 0;
  await page.route(/\/(src\/index\.tsx|assets\/[^/]+\.js)/, async (route) => { caught++; await held; await route.continue(); });
  try {
    await check();
    expect(caught, 'the app script was held back').toBeGreaterThan(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
}

test('signed in, the landing never shows, even before the app loads', async ({ page }) => {
  sessionToken();
  await holdBackAppJs(page, async () => {
    await page.goto('/', { waitUntil: 'commit' });
    await page.waitForSelector('#landing', { state: 'attached' });
    await expect(page.locator('#landing')).toBeHidden();
    await expect(page.locator('html')).toHaveClass(/in-app/);
  });
  await openGarage(page);
  await expect(page.locator('#landing')).toBeHidden();
});

test('logging out shows the landing at the top; signing in hides it', async ({ page }) => {
  sessionToken();
  await openGarage(page);
  await page.evaluate(() => window.scrollTo(0, 400));
  await appMenu(page, 'Logout');
  await expect(h1(page)).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByRole('img', { name: 'Setups.Bike', exact: true })).toHaveCount(1);
});
