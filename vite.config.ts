/// <reference types="vitest/config" />
// Vite build for Setups.Bike (replaced Create React App, Dec 2026).
// - index.html is generated at the project root by scripts/build-landing.js (npm start/build run it).
// - Output stays in build/ and the dev server on :3000, so the deploy workflow, Playwright, the
//   Google dev sign-in client and the passkey origins (PASSKEY_ORIGINS) didn't change.
// - The service worker is src/service-worker.ts, built to build/service-worker.js (the same URL CRA
//   used, so installed apps update normally). We register it ourselves in src/pwa.ts.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
// @ts-expect-error: plain JS, no types
import { landingBoot } from './landing/vite-plugin.mjs';

export default defineConfig({
  plugins: [
    react(),
    landingBoot(), // the landing page paints before the app loads (landing/boot.js)
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'service-worker.ts',
      injectRegister: false, // src/pwa.ts registers it and shows the update notice
      manifest: false, // public/manifest.json is used as is
      injectManifest: {
        // same precache list as CRA had: the app shell only (index.html, JS, CSS)
        globPatterns: ['index.html', 'assets/**/*.{js,css}'],
      },
    }),
  ],
  server: { port: 3000, strictPort: true },
  preview: { port: 3000, strictPort: true },
  build: {
    outDir: 'build',
    // Older iPhones too (Grant, 2026-12-09): Vite's old "modules" baseline instead of its newer
    // default (Safari 16.4+), so iOS 14 and 15 still run the app. CSS follows the same targets.
    target: ['es2020', 'safari14', 'chrome87', 'firefox78', 'edge88'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: 'src/setupTests.ts',
    css: false,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
