# Setups.Bike Lambdas

Source for the API's Lambda functions (us-west-1, Node 24: runtime `nodejs24.x`, async handlers only). App tokens are HS256 JWTs made
and checked with [`jose`](https://github.com/panva/jose) (since 2026-11-21; it replaced `jsonwebtoken`,
whose dependencies break on Node 26). jose is an ES module and Lambda's runtime can't `require()`
one, so the Lambdas load it with `const jose = import("jose")`. Each Lambda keeps one database connection per warm container and reuses it across calls
(`newClient()` at the top of each `index.js`): `connect()` reuses or reopens it (with a quick
`SELECT 1` if it has been idle over a minute), `end()` leaves it open, and a connection-level error
makes the next call reconnect; queries are never retried. This took `getBikes` from ~260 ms to
~90 ms (2026-11-21). Each folder is named after its
Lambda function and deploys on its own. These aren't part of the frontend deploy (GitHub Actions).

| Folder | API route | What it does |
|---|---|---|
| `SetupDotBikes_AddUser` | `addUser` | Sign-in for every method: a provider module in `providers/` (Google, email) verifies the credential, then it finds, links or creates the account (`auth_identity`) and returns `{token, isNew}`. Google: `{accessToken}` (what the app sends). Email: `{provider:"email", action:"requestCode", email}` sends a plain-text 6-digit code through Resend (400 bad address, 429 rate limited: 3 per 15 minutes and 10 a day per address and IP, 30 a day per address, 10 an hour per IP; 502 Resend failed), then `{provider:"email", email, code}` signs in. `{action:"setName", token, firstName, lastName}` saves a name and returns a fresh token. Passkeys (`passkeys.js`, @simplewebauthn/server): `passkeyRegisterOptions`/`passkeyRegisterVerify` (token; max 10 per account, 409 `too_many`/`taken`), `passkeySignInOptions` (public, 60 per IP and site per hour, 429) / `passkeySignInVerify` (`{token, isNew:false}`; 404 `unknown_passkey` for a removed one), `passkeyList`/`passkeyRename`/`passkeyRemove` (token, own passkeys only); options are made for the request's `Origin`, which must be in `PASSKEY_ORIGINS`. Unknown method 400, unverifiable sign-in 401. Env: `JWT`, Neon vars, `RESEND_API_KEY` (email codes), optional `SIGNIN_EMAIL_FROM`, `PASSKEY_ORIGINS` (`https://setups.bike,http://localhost:3000`; without it passkeys answer 400). Unit tests: `npm test` in the folder (runs in PR checks); the zip leaves out `passkeys.test.js` |
| `SetupsDotBike_GetBikes` | `POST getBikes` | Lists a user's bikes in garage order |
| `SetupsDotBike_addBike` | `AddBike` | Adds a bike for the signed-in user |
| `SetupsDotBike_updateBike` | `updateBike` | Saves a bike's tire and suspension settings |
| `SetupsDotBike_DeleteBike` | `DeleteBike` | Deletes bikes by id |
| `setupsDotBike_reorderGarage` | `reorderGarage` | Saves the garage order |
| `SetupsDotBike_bikeSetups` | `POST bikeSetups` | Pro: named setups per bike |
| `SetupsDotBike_rideNotes` | `POST rideNotes` | Pro: ride notes with a settings snapshot |
| `SetupsDotBike_sharedSetups` | `POST sharedSetups` | Pro: share links (viewing needs no sign-in) |
| `SetupsDotBike_deleteAccount` | `POST deleteAccount` | Deletes the signed-in account from the app (bike menu > Delete account): body `{token, confirm: "delete"}`. Cancels every running Stripe subscription first (if Stripe fails, nothing is deleted: 502), runs each sign-in method's cleanup (Apple revoke is a stub until Sign-in 3), deletes the same rows as `db/maintenance/delete_user.sql` in one transaction, then removes the Resend contact. Already gone 200, bad confirm 400, bad token 401. Env: `JWT`, Neon vars, `STRIPE_SECRET_KEY`, `RESEND_API_KEY` |
| `SetupsDotBike_emailPrefs` | `POST emailPrefs` | Marketing email preference: get/set for the signed-in user, keeps the Resend contact in step. A direct invoke with `{"action": "syncAll"}` copies everyone to Resend. Env: `RESEND_API_KEY`, `RESEND_SEGMENT_ID` (Grant sets these in the console); optional `EXCLUDED_USER_IDS` (comma-separated user ids never sent to Resend; empty since 2026-11-22, so the e2e account syncs too and can be a test inbox) |
| `SetupsDotBike_stripeWebhook` | `POST stripeWebhook` | Called by Stripe: keeps `plan` in step with the subscription (signature checked, each event handled once). A completed checkout that turns Pro on also sends one plain-text welcome through Resend with the plan, price, renewal interval, next renewal date and how to cancel (automatic-renewal acknowledgment); a failed email is logged and never fails the webhook. Env: Neon vars, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RESEND_API_KEY` (welcome skipped without it), optional `BILLING_EMAIL_FROM` (default `Setups.Bike <billing@mail.setups.bike>`) |
| `SetupsDotBike_resendWebhook` | `POST resendWebhook` | Called by Resend: unsubscribe, permanent bounce or spam complaint turns `marketing_emails` off (Svix signature checked with `RESEND_WEBHOOK_SECRET`) |

`getBikes`, `account`, `AddBike` and `updateBike` take their input, token included, in the JSON body.
They still read the query string for installed copies of the app from before December 2026; drop that
(and the `GET` methods) once those are gone, because full URLs can end up in logs.
The `POST` methods on `getBikes` and `account` were added to the API on 2026-12-24.

All DB access uses parameterized queries (`$1`, `$2`, ...). Keep it that way: never build SQL
by joining strings with request values.

## Config (Lambda environment variables)
`NEON_HOSTNAME` (Neon pooled host), `NEON_USERNAME` (`setupsbike_app`, the least-privilege role from
migration 006; never the owner), `NEON_PASSWORD`, `NEON_DATABASE`,
`PGSSLMODE=require`, and `JWT` on `addBike`. Secrets stay in the Lambda console, never in this repo.

## Deploy one function
```powershell
cd lambdas\SetupsDotBike_GetBikes
npm ci --omit=dev
Compress-Archive -Force -Path index.js,package.json,package-lock.json,node_modules -DestinationPath function.zip
aws lambda update-function-code --region us-west-1 --function-name SetupsDotBike_GetBikes --zip-file fileb://function.zip
```
Before deploying, publish a version (`aws lambda publish-version`) so you can roll back.

## After a dependency fix (Dependabot)
Dependabot opens one grouped pull request for security fixes (`.github/dependabot.yml`). PR checks
install every Lambda from its lockfile, load its `index.js` and each dependency
(`scripts/lambda-smoke-load.cjs`) and run any tests, so a fix that breaks a Lambda fails the PR.
**Merging does not deploy Lambdas.** After merging, for each folder under `lambdas/` the PR
changed: publish a version (rollback point), upload the new zip as above, then check its logs and a
real call. In the PR, list which Lambdas changed and tick each one once it's deployed. Root-only
changes deploy the site on merge as usual.

Zips uploaded to `s3://codepipeline-us-west-1-708924771225/lambda-deploys/` (the presigned-URL
deploy path) are deleted automatically after 7 days by the bucket's lifecycle rule
`expire-lambda-deploy-zips` (added 2026-11-19). Lambda keeps its own copy of each version.
