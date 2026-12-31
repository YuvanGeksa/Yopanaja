# Batch 7 — Mini-challenge scope cleanup

This batch reduces Yopanaja to a guest-first catalog, one-off checkout, and order-status flow. It is not an operations platform.

## Removed

- Admin login, admin dashboard, KPI/activity chart, order table and in-site order controls.
- Admin-only Fintar Sandbox simulation endpoint and its helper.
- Review submission, public review list, moderation queue and review API.
- Admin authentication helper, admin audit table and obsolete admin/review styles.
- Admin navigation items on desktop and mobile.
- Supabase publishable/anon auth keys, which were only needed for admin login.

## Kept intentionally

- Guest checkout and capability-token order lookup.
- Fintar Sandbox-only QRIS creation and signed webhook verification.
- Idempotency and payment retry recovery, so accidental resubmits do not create duplicate orders.
- Basic database-backed API rate limiting.
- Webhook mismatch retention in `webhook_events` for direct database inspection if an unusual test event occurs. There is no admin UI for it.
- Existing catalog products, including the Pterodactyl Admin product; this is a product name, not an admin feature.

## Database

Added `supabase/005_mini_challenge_cleanup.sql`. Apply it after migrations 001–004 to drop the unused `reviews`, `admins`, and `audit_log` tables. The earlier migrations are retained for clean sequential setup and upgrade compatibility.

## Validation

- TypeScript transpile/syntax checks passed for the edited app and API entry points.
- Full `npm test`, typecheck and Vite build were not run: dependency installation timed out in this environment, so required packages/types were unavailable.
- No live Supabase database was changed. Apply the new cleanup migration manually after reviewing/backing up the project database.
