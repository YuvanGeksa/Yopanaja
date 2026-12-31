-- Yopanaja Batch 5 reliability upgrade.
-- Apply after 001_init.sql, 002_seed.sql and 003_admin.sql.

-- Stable guest-order idempotency: the client sends a UUID request key and a
-- random access token; only hashes of both are persisted.
alter table orders add column if not exists request_key text;
alter table orders add column if not exists request_hash text;
alter table orders add column if not exists customer_phone text;
create unique index if not exists orders_request_key_unique on orders(request_key) where request_key is not null;

-- Persist the exact immutable request used for Fintar idempotency recovery.
alter table payments add column if not exists request_body jsonb;
alter table payments add column if not exists instructions jsonb;
alter table payments add column if not exists fee integer not null default 0 check (fee >= 0);
alter table payments add column if not exists net integer check (net is null or net >= 0);
alter table payments add column if not exists created_at timestamptz not null default now();
create index if not exists payments_order_created_idx on payments(order_id, created_at desc);

-- Persist only normalized event metadata, not the raw webhook body or customer PII.
alter table webhook_events add column if not exists payment_request_id text;
alter table webhook_events add column if not exists order_id text;
alter table webhook_events add column if not exists amount integer;
alter table webhook_events add column if not exists currency text;
alter table webhook_events add column if not exists fee integer;
alter table webhook_events add column if not exists net integer;
alter table webhook_events add column if not exists processing_status text not null default 'processed'
  check (processing_status in ('processed', 'needs_review'));
alter table webhook_events add column if not exists last_error text;
alter table webhook_events add column if not exists processed_at timestamptz;
update webhook_events set processed_at = received_at where processing_status = 'processed' and processed_at is null;

-- Shared atomic rate limits work across Vercel serverless instances.
create table if not exists api_rate_limits (
  key_hash text primary key,
  window_started_at timestamptz not null,
  hits integer not null check (hits >= 0)
);
alter table api_rate_limits enable row level security;

-- Supabase projects can grant new public-schema objects to anon/authenticated
-- by default. This project uses server-side API routes only for these tables.
revoke all on table public.plans, public.orders, public.payments, public.webhook_events,
  public.reviews, public.admins, public.audit_log, public.api_rate_limits
  from public, anon, authenticated;
grant all on table public.plans, public.orders, public.payments, public.webhook_events,
  public.reviews, public.admins, public.audit_log, public.api_rate_limits
  to service_role;
revoke all on sequence public.audit_log_id_seq from public, anon, authenticated;
grant usage, select, update on sequence public.audit_log_id_seq to service_role;
revoke all on table api_rate_limits from public, anon, authenticated;
grant all on table api_rate_limits to service_role;

create or replace function consume_rate_limit(p_key_hash text, p_limit integer, p_window_seconds integer)
returns table(allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_started timestamptz;
  v_hits integer;
  v_retry integer;
begin
  if p_key_hash is null or length(p_key_hash) <> 64 or p_limit < 1 or p_window_seconds < 1 then
    raise exception 'invalid rate limit arguments';
  end if;

  -- Opportunistic garbage collection keeps abandoned client/IP keys bounded.
  if random() < 0.01 then
    delete from api_rate_limits where window_started_at < now() - interval '24 hours';
  end if;

  insert into api_rate_limits(key_hash, window_started_at, hits)
  values (p_key_hash, now(), 1)
  on conflict (key_hash) do update set
    window_started_at = case
      when api_rate_limits.window_started_at + make_interval(secs => p_window_seconds) <= now() then now()
      else api_rate_limits.window_started_at
    end,
    hits = case
      when api_rate_limits.window_started_at + make_interval(secs => p_window_seconds) <= now() then 1
      else api_rate_limits.hits + 1
    end
  returning api_rate_limits.window_started_at, api_rate_limits.hits
  into v_started, v_hits;

  v_retry := greatest(1, ceil(extract(epoch from (v_started + make_interval(secs => p_window_seconds) - now())))::integer);
  return query select (v_hits <= p_limit), v_retry;
end;
$$;
revoke all on function consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function consume_rate_limit(text, integer, integer) to service_role;

-- Serialize concurrent order/payment retries. A still-active pending attempt
-- is returned; an expired pending attempt is closed before a fresh attempt is created.
create or replace function get_or_create_payment_attempt(
  p_order_id uuid,
  p_idempotency_key text,
  p_request_body jsonb
)
returns table(id uuid, provider_id text, idempotency_key text, request_body jsonb, qr_string text,
  checkout_url text, expires_at timestamptz, instructions jsonb, status text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order orders;
  v_payment payments;
begin
  select * into v_order from orders where orders.id = p_order_id for update;
  if not found then raise exception 'order not found'; end if;
  if v_order.status in ('paid', 'cancelled') then raise exception 'order is not payable'; end if;

  update payments set status = 'expired'
  where order_id = p_order_id and payments.status = 'pending'
    and expires_at is not null and expires_at <= now();

  select * into v_payment from payments
  where order_id = p_order_id and provider = 'fintar' and payments.status = 'pending'
    and (expires_at is null or expires_at > now())
  order by created_at desc limit 1 for update;

  if found then
    return query select v_payment.id, v_payment.provider_id, v_payment.idempotency_key,
      v_payment.request_body, v_payment.qr_string, v_payment.checkout_url,
      v_payment.expires_at, v_payment.instructions, v_payment.status;
    return;
  end if;

  if p_request_body is null then raise exception 'invalid payment request snapshot'; end if;
  if jsonb_typeof(p_request_body -> 'order_items') is distinct from 'array' then
    raise exception 'invalid payment order items snapshot';
  end if;
  if jsonb_array_length(p_request_body -> 'order_items') = 0 then
    raise exception 'empty payment order items snapshot';
  end if;
  if jsonb_typeof(p_request_body -> 'customer') is distinct from 'object' then
    raise exception 'invalid payment customer snapshot';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) < 10 or length(p_idempotency_key) > 255 then
    raise exception 'invalid idempotency key';
  end if;

  insert into payments(order_id, provider, amount, currency, idempotency_key, request_body, status)
  values (p_order_id, 'fintar', v_order.amount, 'IDR', p_idempotency_key, p_request_body, 'pending')
  returning * into v_payment;

  update orders set status = 'pending' where orders.id = p_order_id;
  return query select v_payment.id, v_payment.provider_id, v_payment.idempotency_key,
    v_payment.request_body, v_payment.qr_string, v_payment.checkout_url,
    v_payment.expires_at, v_payment.instructions, v_payment.status;
end;
$$;
revoke all on function get_or_create_payment_attempt(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function get_or_create_payment_attempt(uuid, text, jsonb) to service_role;

-- Reconcile webhook events atomically. Mismatches are retained without being
-- marked processed, so an administrator can safely retry after investigation.
create or replace function apply_payment_event(
  p_event_id text,
  p_type text,
  p_provider_id text,
  p_order_id text,
  p_amount integer,
  p_currency text,
  p_fee integer,
  p_net integer
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event webhook_events;
  v_payment payments;
  v_inserted integer;
  v_target_status text;
begin
  if p_event_id is null or p_event_id = '' or p_type not in ('payment.paid', 'payment.expired', 'payment.failed') then
    raise exception 'invalid payment event';
  end if;

  select * into v_event from webhook_events
  where provider = 'fintar' and event_id = p_event_id for update;
  if found and v_event.processing_status = 'processed' then return 'duplicate'; end if;

  select * into v_payment from payments
  where provider = 'fintar' and (
    provider_id = p_provider_id
    or (provider_id is null and order_id::text = p_order_id and status = 'pending')
  )
  order by created_at desc limit 1 for update;

  if not found or v_payment.order_id::text is distinct from p_order_id
    or v_payment.amount is distinct from p_amount
    or v_payment.currency is distinct from p_currency then
    if found then
      v_target_status := 'mismatch';
    else
      v_target_status := 'unmatched';
    end if;
    if v_event.event_id is null then
      insert into webhook_events(provider, event_id, type, payment_request_id, order_id,
        amount, currency, fee, net, processing_status, last_error)
      values ('fintar', p_event_id, p_type, p_provider_id, p_order_id,
        p_amount, p_currency, p_fee, p_net, 'needs_review', v_target_status)
      on conflict (provider, event_id) do nothing;
    else
      update webhook_events set type = p_type, payment_request_id = p_provider_id,
        order_id = p_order_id, amount = p_amount, currency = p_currency,
        fee = p_fee, net = p_net, processing_status = 'needs_review', last_error = v_target_status
      where provider = 'fintar' and event_id = p_event_id;
    end if;
    return 'needs_review';
  end if;

  if v_event.event_id is null then
    insert into webhook_events(provider, event_id, type, payment_request_id, order_id,
      amount, currency, fee, net, processing_status, processed_at)
    values ('fintar', p_event_id, p_type, p_provider_id, p_order_id,
      p_amount, p_currency, p_fee, p_net, 'processed', now())
    on conflict (provider, event_id) do nothing;
    get diagnostics v_inserted = row_count;
    if v_inserted = 0 then
      select * into v_event from webhook_events
      where provider = 'fintar' and event_id = p_event_id for update;
      if v_event.processing_status = 'processed' then return 'duplicate'; end if;
    end if;
  else
    update webhook_events set type = p_type, payment_request_id = p_provider_id,
      order_id = p_order_id, amount = p_amount, currency = p_currency,
      fee = p_fee, net = p_net, processing_status = 'processed',
      last_error = null, processed_at = now()
    where provider = 'fintar' and event_id = p_event_id;
  end if;

  if p_type = 'payment.paid' then
    update payments set status = 'succeeded', provider_id = coalesce(provider_id, p_provider_id),
      fee = p_fee, net = p_net
    where id = v_payment.id;
    update orders set status = 'paid', paid_at = coalesce(paid_at, now())
    where id = v_payment.order_id;
  else
    update payments set status = case when status = 'succeeded' then 'succeeded' else split_part(p_type, '.', 2) end,
      provider_id = coalesce(provider_id, p_provider_id), fee = p_fee, net = p_net
    where id = v_payment.id;
    if not exists (select 1 from payments where order_id = v_payment.order_id and status = 'pending') then
      update orders set status = split_part(p_type, '.', 2)
      where id = v_payment.order_id and status <> 'paid';
    end if;
  end if;
  return 'applied';
end;
$$;
revoke all on function apply_payment_event(text, text, text, text, integer, text, integer, integer) from public, anon, authenticated;
grant execute on function apply_payment_event(text, text, text, text, integer, text, integer, integer) to service_role;

-- Remove the earlier six-argument implementation so every caller uses the
-- reconciliation-aware signature above.
drop function if exists apply_payment_event(text, text, text, text, integer, text);
