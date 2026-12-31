# Yopanaja

Yopanaja is an open-source digital-services storefront for browsing service plans, creating guest orders, and demonstrating QRIS payments through **Fintar Sandbox only**. The Sandbox QR is intentionally non-payable and does not move real money.

> Payment mode is deliberately locked to Sandbox in this project. Do not add live-payment credentials or represent a test event as money received.

## Current features

This is deliberately a small mini-challenge storefront: there is no admin dashboard, customer account system, review system or order-management back office. A visitor can browse, place a guest order and check that order on the same device.

- iOS-inspired responsive interface with a collapsible desktop sidebar, mobile tab bar, focused checkout sheet and order detail layout.
- Consistent Geist typography, restrained translucent navigation, accessible focus states and reduced-motion support.

- Guest-first catalog and checkout; browsing does not require an account.
- Server-side plan lookup and price calculation from Supabase.
- Guest order access through a random capability token. Only its SHA-256 hash is stored.
- Stable request idempotency for order creation and a persisted Fintar request snapshot for timeout recovery.
- Fintar Direct API QRIS creation, account-specific QRIS amount limits, QR payload rendering and expiry display.
- Raw-body `Fintar-Signature-V1` HMAC verification, event deduplication and a reconciliation queue for unmatched/mismatched events.
- Database-backed rate limits shared between Vercel serverless instances.
- Responsive catalog and two distinct Open Graph compositions.

The product catalog currently includes Pterodactyl Panel, DigitalOcean VPS, Pterodactyl Admin and Pterodactyl Reseller plans. Prices in `supabase/002_seed.sql` are provisional and must be reviewed before any public business use. Fulfillment remains `awaiting_manual`; external provisioning is not implemented.

## UI/UX design direction

The visual system adapts the supplied Apple × Linear × Vercel design reference to the Yopanaja service catalog: neutral surfaces, clear typographic hierarchy, concise labels, restrained translucency, compact technical metadata and functional micro-interactions. The design intentionally avoids excessive glassmorphism, gradients, decorative artwork and nested cards. The interface supports light and dark system appearance, small touch screens, safe-area insets and `prefers-reduced-motion`. See [`BATCH6_CHANGELOG.md`](./BATCH6_CHANGELOG.md) for this UI refinement batch.

## Screenshots

No application screenshots are included yet. Add only captures taken from the running application after the environment is configured; the Open Graph artwork is not a substitute for product screenshots.

## Tech stack

- React 19 + TypeScript
- Vite 6
- Vercel Node.js serverless API routes
- Supabase PostgreSQL and Supabase Auth
- Fintar Direct API (Sandbox only)

## Requirements

- Node.js 20 or later
- npm
- A Supabase project
- A Fintar Sandbox merchant key and Sandbox webhook signing secret
- Vercel account for deployment

## Local setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env.local` and fill in the Supabase and Fintar **test** values. Never add real values to Git.
3. Apply the SQL scripts in the order shown in [Supabase setup](#supabase-setup).
4. Run the Vercel local runtime so `/api/*` routes are available:

   ```bash
   npx vercel dev
   ```

   `npm run dev` starts the Vite frontend only; it does not run the Vercel API routes.

## Supabase setup

Run these files in the Supabase SQL Editor in order:

1. `supabase/001_init.sql`
2. `supabase/002_seed.sql`
3. `supabase/003_admin.sql`
4. `supabase/004_reliability.sql`
5. `supabase/005_mini_challenge_cleanup.sql`

The fourth script adds request/payment snapshots, webhook mismatch tracking, shared rate limiting and atomic payment-attempt functions. The fifth script removes the unused admin and review tables. Back up any existing database before applying schema changes. Do not run the seed script repeatedly without checking for duplicate plan IDs.

## Environment variables

| Variable | Purpose | Exposure |
|---|---|---|
| `PAYMENT_PROVIDER` | Must be `fintar` | Server |
| `PAYMENT_MODE` | Must be `sandbox` | Server |
| `FINTAR_SECRET_KEY` | Fintar test key beginning `ft_test_` | Server only |
| `FINTAR_WEBHOOK_SECRET` | Current Sandbox endpoint signing secret | Server only |
| `FINTAR_WEBHOOK_PREVIOUS_SECRET` | Optional previous Sandbox secret during the provider rotation window | Server only |
| `SUPABASE_URL` | Supabase project URL | Server |
| `SUPABASE_SECRET_KEY` | Preferred privileged server-side Data API key (`sb_secret_*`) | Server only; sent through `apikey`, never `Authorization: Bearer` |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional legacy JWT fallback for server access | Server only; never expose in browser |
| `RATE_LIMIT_SALT` | Random salt of at least 32 characters for one-way IP hash keys | Required server secret |

Do not prefix secrets with `VITE_` or put them in frontend code. The API rejects Fintar keys that are not Sandbox keys. Supabase's newer `sb_secret_*` key is an API key, not a JWT: this code sends it only in the `apikey` header. Legacy `service_role` JWTs remain supported by the fallback variable.

## Fintar Sandbox setup

The integration follows [`FINTAR_INTEGRATION_SPEC.md`](./FINTAR_INTEGRATION_SPEC.md):

1. Set `PAYMENT_PROVIDER=fintar` and `PAYMENT_MODE=sandbox`.
2. Set `FINTAR_SECRET_KEY` to a test key beginning with `ft_test_`.
3. Configure a Sandbox webhook in the Fintar Developer area at:

   `https://YOUR-VERCEL-DOMAIN/api/webhooks/fintar`

4. Subscribe to `payment.paid`, `payment.expired` and `payment.failed`.
5. Copy the endpoint's Sandbox signing secret to `FINTAR_WEBHOOK_SECRET`.
6. Deploy and send a test delivery from the Fintar Sandbox dashboard. Confirm the order status changes only after a valid signed webhook.

The QRIS minimum, maximum and required customer fields are read from `GET /v1/payment_methods`. The app does not treat a client redirect or a button click as proof of payment.

## Order/payment reliability

- The browser generates a UUID idempotency key and a random order access token for a single checkout attempt. The in-progress form draft and key are kept in tab-scoped `sessionStorage` for up to 30 minutes, so a reload can resume the identical request. Re-submitting the same unchanged form uses the same values.
- The server stores only hashes of the order access token and request key, and rejects a reused key with a different request payload.
- A payment attempt and its exact Fintar request snapshot are persisted before calling Fintar. A retry therefore reuses the same provider idempotency key and body.
- A new payment attempt is created only after the existing one has failed or expired (including expiry by timestamp).
- Signed but unmatched/mismatched events are retained with a `needs_review` marker in `webhook_events`; there is intentionally no admin dashboard or in-site reconciliation UI in this mini-challenge build.
- `payment.paid` can recover a previously failed/expired order. Older failure/expiry events cannot overwrite an already paid order.

## Deploy to Vercel

1. Import this repository into Vercel.
2. Keep the default Vite build command (`npm run build`) and output directory (`dist`).
3. Add all server-side environment variables from the table above to the correct deployment environments.
4. Apply all Supabase SQL scripts before testing checkout.
5. Configure the Fintar Sandbox webhook URL and test its delivery.
6. Confirm deployment logs do not contain secrets, tokens, raw payment payloads or customer personal data.

`vercel.json` adds basic security headers. The API routes rely on Vercel's Node.js runtime.

## Tests and checks

```bash
npm test
npm run typecheck
npm run build
```

The test suite covers order idempotency, payment retry recovery, Fintar response validation, shared rate limiting, Supabase API-key headers, webhook signature verification and rotation, and malformed/tampered/old webhook requests. A local test run does not replace end-to-end tests against a real Fintar Sandbox account and a Supabase test project.

Before production-like use, manually test:

- guest catalog and checkout,
- order-create timeout followed by retry with the identical request,
- Fintar create timeout recovery,
- missing QR payload and provider expiry,
- retry after expiry,
- valid/invalid/old webhook signatures,
- duplicate and out-of-order webhooks,
- unmatched/mismatched webhook retention for manual database inspection if needed,
- rate-limit behavior,
- RLS and service-role isolation,
- mobile/tablet/desktop layouts and accessibility (keyboard navigation, VoiceOver/TalkBack where available, reduced motion and high-contrast settings).

## Product and fulfillment limitations

Final prices, plan attributes, product-specific fields and fulfillment rules still require owner confirmation. The current fulfillment status is manual; this repository does not provision DigitalOcean VPS or Pterodactyl servers automatically. Customer accounts/order history beyond the guest capability-token flow, product management UI and all admin/dashboard features are intentionally excluded because this is a small one-off mini-challenge storefront.

## Contribution

1. Fork the repository.
2. Create a focused branch for the change.
3. Add or update tests for behavior changes.
4. Run the test, typecheck and build commands.
5. Open a pull request describing the change and any database migration required.

## License

No `LICENSE` file is included yet. The project license is pending owner confirmation; do not assume MIT or another license until one is explicitly added.
