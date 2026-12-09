import { test, expect } from './fixtures';
import type { Page, Locator } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  TEST_BRAND, appMenu, bikeCard, openGarage, removeTestBikes, sessionToken, setSetting, waitIdle,
} from './helpers';

// Saves a screenshot of every screen for before/after comparisons (playwright.visual.config.ts).
// Each project (light/dark x desktop/phone) adds two throwaway E2E Test bikes, walks the app
// and removes them again. The console guard in fixtures.ts still applies, so a new MUI or
// React warning fails the run.
test.describe.configure({ mode: 'serial' });

const OUT = process.env.SHOTS_DIR || 'test-results/shots';
let token: string;

test.beforeAll(async ({ request }) => {
  token = sessionToken();
  await removeTestBikes(request, token);
});
test.afterAll(async ({ request }) => {
  if (token) await removeTestBikes(request, token);
});

function shooter(page: Page, project: string) {
  const dir = path.join(OUT, project);
  mkdirSync(dir, { recursive: true });
  let n = 0;
  return async (name: string, target?: Locator) => {
    // let MUI transitions (fades, menus, ripples) finish
    await page.waitForTimeout(400);
    const file = path.join(dir, `${String(++n).padStart(2, '0')}-${name}.png`);
    if (target) await target.screenshot({ path: file, animations: 'disabled' });
    else await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  };
}

async function addBike(page: Page, model: string) {
  await appMenu(page, 'Add a New Bike');
  const dialog = page.getByRole('dialog', { name: 'Add a bike' });
  await dialog.getByLabel('Brand').fill(TEST_BRAND);
  await dialog.getByLabel('Model').fill(model);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await waitIdle(page);
  await expect(bikeCard(page, model)).toBeVisible();
}

test('signed out', async ({ browser }, info) => {
  const context = await browser.newContext({ ...info.project.use, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const shot = shooter(page, info.project.name);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /saved for every bike/i })).toBeVisible();
  await shot('landing');
  await page.getByRole('link', { name: /clip in/i }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await page.waitForTimeout(800); // the email field's passkey autofill request settles
  await shot('signin-dialog', dialog);
  await dialog.getByLabel('Email').click();
  await shot('signin-email-focused', dialog);
  await context.close();
});

test('signed in', async ({ page }, info) => {
  const shot = shooter(page, `${info.project.name}`);
  const a = 'Shots Alpha';
  const b = 'Shots Bravo';
  await page.addInitScript(() => localStorage.setItem('setupsbike.passkeyOffer', 'dismissed'));
  await openGarage(page);
  await shot('garage-empty');

  // app menu and the add dialog, with a focused field
  await page.getByTestId('PedalBikeIcon').click();
  await shot('app-menu');
  await page.getByRole('menuitem', { name: 'Add a New Bike' }).click();
  const add = page.getByRole('dialog', { name: 'Add a bike' });
  await add.getByLabel('Brand').click();
  await shot('add-bike-focused', add);
  await add.getByLabel('Brand').fill(TEST_BRAND);
  await add.getByLabel('Model').fill(a);
  await add.getByRole('button', { name: 'Save' }).click();
  await waitIdle(page);
  await addBike(page, b);

  // fill in the first bike: settings, dual adjusters, a saved setup
  const card = bikeCard(page, a).first();
  await setSetting(page, a, 'front_tire', 24);
  await setSetting(page, a, 'rear_sus_pressure', 185);
  await card.getByRole('button', { name: 'Compression adjusters' }).first().click();
  await shot('cog-menu');
  await page.getByRole('menuitem', { name: 'Dual' }).click();
  await setSetting(page, a, 'front_sus_comp_1', 8);
  await expect(card.getByRole('status')).toHaveText('Saved');
  await card.locator('input[name="rear_tire"]').click();
  await shot('card-input-focused', card);

  const picker = card.locator('.setupPicker button');
  await picker.click();
  await shot('setup-picker-menu');
  await page.getByRole('menuitem', { name: /Save current settings as new setup/ }).click();
  const save = page.getByRole('dialog', { name: 'Save as new setup' });
  await save.getByLabel('Setup name').fill('Dry');
  await shot('save-setup-dialog', save);
  await save.getByRole('button', { name: 'Save' }).click();
  await waitIdle(page);
  await setSetting(page, a, 'front_tire', 22);
  await expect(picker).toHaveText('Dry (edited)');
  await expect(card.getByRole('status')).toHaveText('Saved');
  await shot('garage-two-bikes');
  await shot('card-edited', card);

  // rides
  await card.getByRole('button', { name: 'Log ride' }).click();
  const log = page.getByRole('dialog', { name: 'Log a ride' });
  await log.getByLabel('Trail or place').fill('Shots trail');
  await log.getByRole('button', { name: 'Tacky' }).click();
  await shot('log-ride-dialog', log);
  await log.getByRole('button', { name: 'Log ride' }).click();
  // saving opens the bike's ride history
  const history = page.getByRole('dialog', { name: `Rides · ${a}` });
  await expect(history.getByText('Shots trail')).toBeVisible();
  await shot('rides-dialog', history);
  await history.getByRole('button', { name: 'Ride actions' }).click();
  await shot('ride-actions-menu');
  await page.keyboard.press('Escape');
  await history.getByRole('button', { name: 'Close' }).click();

  // share
  await card.getByRole('button', { name: 'Share' }).click();
  const share = page.getByRole('dialog', { name: `Share ${a}` });
  await shot('share-dialog', share);
  await share.getByRole('button', { name: 'Make a link to the current settings' }).click();
  await waitIdle(page);
  await page.waitForTimeout(500);
  await shot('share-dialog-link', share);
  await share.getByRole('button', { name: 'Remove link' }).click();
  await waitIdle(page);
  await share.getByRole('button', { name: 'Done' }).click();

  // every dialog in the app menu (only opened and closed, nothing saved)
  const menuDialogs: [string, string][] = [
    ["Reorder Bike's in Garage", 'Reorder garage'],
    ['Retire a Bike from Garage', 'Retire bikes'],
    ['Email preferences', 'Email preferences'],
    ['Passkeys', 'Passkeys'],
    ['Delete account', 'Delete your account?'],
  ];
  for (const [item, title] of menuDialogs) {
    await page.getByTestId('PedalBikeIcon').click();
    const menuItem = page.getByRole('menuitem', { name: item });
    if (!(await menuItem.count())) { await page.keyboard.press('Escape'); continue; }
    await menuItem.click();
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    await shot(`menu-${title.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '')}`, dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});
