import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

// Screenshots of every screen, light and dark, desktop and phone, for before/after checks on
// upgrades (MUI, React). Not a test: it never fails on a visual difference, it only saves PNGs.
// Run: SHOTS_DIR=<folder> npx playwright test -c playwright.visual.config.ts
// Uses the same saved test-account session as npm run e2e (e2e/README.md).
export default defineConfig({
  ...base,
  testMatch: /visual\.capture\.ts/,
  reporter: [['list']],
  timeout: 150_000,
  projects: [
    { name: 'desktop-light', use: { ...devices['Desktop Chrome'], colorScheme: 'light' } },
    { name: 'desktop-dark', use: { ...devices['Desktop Chrome'], colorScheme: 'dark' } },
    { name: 'phone-light', use: { ...devices['Pixel 7'], colorScheme: 'light' } },
    { name: 'phone-dark', use: { ...devices['Pixel 7'], colorScheme: 'dark' } },
  ],
});
