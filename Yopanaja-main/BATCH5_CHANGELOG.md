# Yopanaja Batch 5 — Reliability and QA

## Implemented

- Added stable checkout request idempotency with a browser-side capability token and tab-scoped draft recovery (30-minute validity).
- Persisted immutable Fintar request snapshots before the provider request; retries reuse the original request body and provider idempotency key.
- Added `/api/orders/payment` recovery for unfinished Fintar creates, retrieval of missing QR payloads, and a fresh attempt only after a previous attempt expires/fails.
- Made concurrent payment retries return an already-active attempt rather than reporting a false failure.
- Added strict validation for retrieved Fintar Sandbox QRIS transactions, including `livemode`, QRIS method, IDR currency, amount, ID format, QR payload, expiry, and the official checkout host.
- Added support for the current and previous Fintar Sandbox webhook signing secrets during provider key rotation.
- Kept raw-body HMAC verification, timestamp tolerance, event header validation, and duplicate/mismatch processing safeguards.
- Added webhook reconciliation visibility/action in the admin interface.
- Added database-backed IP rate limits for checkout, order reads, payment retry, catalog, public reviews, review submissions, admin login/reads, admin publishing, admin reconciliation, and payment simulation.
- Added the `004_reliability.sql` migration for request/payment snapshots, atomic payment-attempt creation, webhook reconciliation state, shared rate limits, and service-role-only database access.
- Added support for Supabase `sb_secret_*` and `sb_publishable_*` keys while retaining legacy JWT environment variable fallbacks.
- Expanded README, `.env.example`, TypeScript configuration, package scripts, metadata and the included Fintar integration specification.
- Added tests for checkout idempotency, retry recovery, transaction validation, rate limits, Supabase key headers, webhook validation/rotation, and admin simulator restrictions.

## Validation performed

- Backend/API/server/test TypeScript check using the globally available TypeScript compiler: passed.
- Node test suite executed through the available global `ts-node` ESM loader: 20 tests passed, 0 failed. The repository's `npm test` script is configured to use the pinned `tsx` dependency, but was not invoked because dependencies could not be installed here.
- Strict TypeScript check for API routes, server modules and tests: passed.
- `npm install` could not complete in this environment because package installation timed out. Therefore the full project `npm run typecheck`, Vite production build, and browser QA were not run here.
- The Supabase migration was written but was not applied to a live Supabase project. Run the SQL files in README order on a backed-up test project before deploying.

## Still pending by design or environment limitation

- Final pricing, product rules, exact checkout fields and fulfillment behavior need owner confirmation.
- Product management and expanded fulfillment/admin workflow are not implemented.
- Customer accounts/order history beyond guest order capability tokens remain undecided.
- Review moderation policy beyond admin publishing remains to be confirmed.
- A screenshot of the running application and the project license remain pending; no license has been assumed or added.
- End-to-end Fintar Sandbox, live Supabase RLS, deployment, mobile browser and accessibility tests still need to be performed against a configured environment.
