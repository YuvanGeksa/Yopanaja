-- Remove unused admin-dashboard and review features for the one-off mini-challenge storefront.
-- Apply after 001_init.sql through 004_reliability.sql.
-- This does not remove orders, payments, webhook verification, idempotency or rate limiting.
drop table if exists public.audit_log;
drop table if exists public.admins;
drop table if exists public.reviews;
