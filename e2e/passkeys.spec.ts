// Passkeys against the live addUser Lambda and database, with Chrome's virtual authenticator
// (DevTools protocol): it acts like a laptop's or phone's built-in one, creating and signing real
// passkeys for localhost, and says yes to every prompt. Needs PASSKEY_ORIGINS on addUser to
// include http://localhost:3000.
//
// Lesson from PumpMap (6779567): because the virtual authenticator says yes to everything,
// Playwright's Chromium can complete the email field's autofill request (conditional mediation)
// on its own, signing in before a test clicks anything. The button tests turn that request off
// with noAutofill(); the last test checks the autofill request itself.
//
// The test account's passkeys are removed before and after each test.
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { API, appMenu, openGarage, sessionToken, waitIdle } from './helpers';

async function removeAllPasskeys(request: APIRequestContext) {
  const token = sessionToken();
  const list = await request.post(`${API}/addUser`, { data: { action: 'passkeyList', token } });
  expect(list.status()).toBe(200);
  for (const p of (await list.json()).passkeys) {
    const del = await request.post(`${API}/addUser`, { data: { action: 'passkeyRemove', token, id: p.id } });
    expect(del.status()).toBe(200);
  }
}

async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  return {
    credentials: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
  };
}

// The browser says it can't offer passkeys in autofill, so only the button asks.
async function noAutofill(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { value: async () => false });
  });
}

async function logOut(page: Page) {
  await appMenu(page, 'Logout');
  await expect(page.getByRole('link', { name: /clip in/i }).first()).toBeVisible();
}

async function openSignIn(page: Page) {
  await page.getByRole('link', { name: /clip in/i }).first().click();
  return page.getByRole('dialog');
}

// An email-code sign-in with addUser's two email answers faked (no email is sent); the "verified"
// answer is the test account's real token. Passkey requests go to the real Lambda.
async function fakeCodeSignIn(page: Page) {
  await page.route('**/test/addUser', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (String(body.action || '').startsWith('passkey')) return route.continue();
    if (body.action === 'requestCode') return route.fulfill({ status: 200, body: JSON.stringify({ sent: true }) });
    return route.fulfill({ status: 200, body: JSON.stringify({ token: sessionToken(), isNew: false }) });
  });
  const dialog = await openSignIn(page);
  await dialog.getByLabel('Email').fill('rider@example.com');
  await dialog.getByRole('button', { name: 'Email me a code' }).click();
  await dialog.getByLabel('Digit 1 of 6').fill('222222');
  await expect(page.getByRole('heading', { name: /^Welcome/ })).toBeVisible();
  await waitIdle(page);
}

test.beforeEach(async ({ request }) => removeAllPasskeys(request));
test.afterEach(async ({ request }) => removeAllPasskeys(request));

test('add a passkey from the menu, sign in with it, rename it, remove it', async ({ page, consoleProblems }) => {
  await noAutofill(page);
  const device = await addAuthenticator(page);
  await openGarage(page);

  await appMenu(page, 'Passkeys');
  const dialog = page.getByRole('dialog', { name: 'Passkeys' });
  await expect(dialog.getByText('No passkeys yet.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Add a passkey' }).click();
  const list = dialog.getByRole('list', { name: 'Your passkeys' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText(/\(Chrome\)/);
  await expect(list).toContainText('not used yet');
  expect(await device.credentials()).toHaveLength(1);
  // the same device can't add a second one for this account
  await dialog.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(dialog.getByRole('alert')).toContainText(/already has a passkey/);
  await dialog.getByRole('button', { name: 'Done' }).click();

  // next time: no Google, no email, no code
  await logOut(page);
  const signIn = await openSignIn(page);
  await signIn.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('heading', { name: /^Welcome/ })).toBeVisible();
  await waitIdle(page);
  // signed in with a passkey, so no offer to add one
  await expect(page.getByRole('region', { name: /Sign in faster/ })).toHaveCount(0);

  await appMenu(page, 'Passkeys');
  await expect(list).toContainText('last used');
  await list.getByRole('button', { name: /^Rename/ }).click();
  const rename = page.getByRole('dialog', { name: 'Rename passkey' });
  await rename.getByLabel('Name').fill('Shop laptop');
  await rename.getByRole('button', { name: 'Save' }).click();
  await expect(list).toContainText('Shop laptop');

  await list.getByRole('button', { name: 'Remove Shop laptop' }).click();
  const confirm = page.getByRole('dialog', { name: 'Remove passkey?' });
  await expect(confirm).toContainText('Shop laptop stops working for Setups.Bike');
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(dialog.getByText('No passkeys yet.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  // the device still has it, but the account doesn't
  await logOut(page);
  const again = await openSignIn(page);
  await again.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(again.getByRole('alert')).toContainText(/isn't on a Setups\.Bike account anymore/);
  // the browser logs the (deliberate) 404 itself
  const expected404 = consoleProblems.findIndex((p) => /status of 404/.test(p));
  expect(expected404).toBeGreaterThanOrEqual(0);
  consoleProblems.splice(expected404, 1);
});

test('offered once after a code sign-in: Add a passkey', async ({ page }) => {
  await noAutofill(page);
  const device = await addAuthenticator(page);
  await openGarage(page);
  await logOut(page);
  await fakeCodeSignIn(page);
  const offer = page.getByRole('region', { name: 'Sign in faster next time' });
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('Passkey added. Next time, sign in with it instead of a code.')).toBeVisible();
  await expect(offer).toHaveCount(0);
  expect(await device.credentials()).toHaveLength(1);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('Not now is remembered on this device', async ({ page }) => {
  await noAutofill(page);
  await addAuthenticator(page);
  await openGarage(page);
  await logOut(page);
  await fakeCodeSignIn(page);
  await page.getByRole('region', { name: 'Sign in faster next time' }).getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByRole('region', { name: /Sign in faster/ })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('setupsbike.passkeyOffer'))).toBe('dismissed');

  await logOut(page);
  await fakeCodeSignIn(page);
  await page.waitForTimeout(1500); // the offer's check is quick; give it time to (not) appear
  await expect(page.getByRole('region', { name: /Sign in faster/ })).toHaveCount(0);
  // the menu can still add one
  await appMenu(page, 'Passkeys');
  await page.getByRole('dialog', { name: 'Passkeys' }).getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('list', { name: 'Your passkeys' }).getByRole('listitem')).toHaveCount(1);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('the email field offers passkeys in autofill, and stops asking once a code is sent', async ({ page }) => {
  // Record every passkey request the page makes, and how it ends, without answering any.
  await page.addInitScript(() => {
    const log: { mediation?: string; ended?: string }[] = [];
    (window as any).passkeyRequests = log;
    Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { value: async () => true });
    // only passkey requests: Google's sign-in script makes its own FedCM ({ identity }) request
    // on logout (googleLogout -> disableAutoSelect), which goes through untouched
    const realGet = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (options?: CredentialRequestOptions) => {
      if (!options?.publicKey) return realGet(options);
      const entry: { mediation?: string; ended?: string } = { mediation: options?.mediation };
      log.push(entry);
      return new Promise((_, reject) => options?.signal?.addEventListener('abort', () => {
        entry.ended = 'aborted';
        reject(new DOMException('aborted', 'AbortError'));
      }));
    };
  });
  await page.route('**/test/addUser', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (body.action === 'requestCode') return route.fulfill({ status: 200, body: JSON.stringify({ sent: true }) });
    return route.continue();
  });
  const requests = () => page.evaluate(() => (window as any).passkeyRequests);

  await openGarage(page);
  await logOut(page);
  const dialog = await openSignIn(page);
  await expect(dialog.getByLabel('Email')).toHaveAttribute('autocomplete', 'email webauthn');
  await expect.poll(requests).toEqual([{ mediation: 'conditional' }]);

  // sending a code cancels the waiting request quietly (no error on the screen)
  await dialog.getByLabel('Email').fill('someone@example.com');
  await dialog.getByRole('button', { name: 'Email me a code' }).click();
  await expect(dialog.getByLabel('Digit 1 of 6')).toBeVisible();
  await expect.poll(requests).toEqual([{ mediation: 'conditional', ended: 'aborted' }]);
  await expect(dialog.getByRole('alert')).toHaveCount(0);

  // back to the first step: it asks again
  await dialog.getByRole('button', { name: 'Change email' }).click();
  await expect.poll(requests).toHaveLength(2);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
