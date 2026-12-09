# Setups.Bike

A simple app for recording suspension settings for a fleet of bicycles

## How to access

Open [https://Setups.Bike](https://Setups.Bike) and authenticate with google to view it in the browser.

## Development

- `npm start` runs the app on localhost:3000 against the live API (Vite, Node 26).
- `npm test` runs the component tests (Vitest, API mocked); `npm run test:watch` reruns them on save.
- `npm run lint` runs ESLint on `src/`.
- `npm run build` type-checks and builds to `build/`; `npm run preview` serves that build on :3000
  (the service worker only runs in a build, not in `npm start`).
- `npm run e2e` runs the end-to-end tests (Playwright, real API and database); see [e2e/README.md](e2e/README.md).
- Docs: [roadmap](docs/ROADMAP.md), [database](docs/DATABASE.md), [style guide](docs/STYLE_GUIDE.md), [human in the loop: decisions log](docs/HUMAN_IN_THE_LOOP.md).

### Happy trails!

---

Source shown for portfolio purposes. All rights reserved; see [LICENSE](LICENSE).

