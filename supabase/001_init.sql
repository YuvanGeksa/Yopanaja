create table plans(id text primary key, product text not null, name text not null, price int not null check(price>0), specs jsonb not null default '{}', needs text[] not null default '{}', active boolean not null default true);
create table orders(id uuid primary key default gen_random_uuid(), access_hash text not null, plan_id text not null references plans, amount int not null check(amount>0), customer_name text not null, customer_email text not null, inputs jsonb not null default '{}', status text not null default 'pending' check(status in('pending','paid','failed','expired','cancelled')), fulfillment text not null default 'awaiting_manual', created_at timestamptz not null default now(), paid_at timestamptz);
create table payments(id uuid primary key default gen_random_uuid(), order_id uuid not null references orders, provider text not null default 'fintar', provider_id text unique, livemode boolean not null default false check(not livemode), status text not null default 'pending' check(status in('pending','succeeded','failed','expired','canceled')), amount int not null, currency text not null default 'IDR', idempotency_key text not null unique, qr_string text, checkout_url text, expires_at timestamptz);
create index on payments(order_id);
create table webhook_events(provider text, event_id text, type text not null, received_at timestamptz not null default now(), primary key(provider,event_id));
create table reviews(id uuid primary key default gen_random_uuid(), order_id uuid not null unique references orders, display_name text not null check(length(display_name) between 2 and 40), rating int not null check(rating between 1 and 5), body text not null check(length(body)<=500), published boolean not null default false, created_at timestamptz not null default now());
alter table plans enable row level security;
alter table orders enable row level security;
alter table payments enable row level security;
alter table webhook_events enable row level security;
alter table reviews enable row level security;
create policy public_catalog on plans for select using(active);

create function apply_payment_event(p_event_id text,p_type text,p_provider_id text,p_order_id text,p_amount int,p_currency text)
returns text language plpgsql security definer set search_path=public as $$
declare p payments;
begin
  insert into webhook_events values('fintar',p_event_id,p_type) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  select * into p from payments where provider_id=p_provider_id or (provider_id is null and order_id::text=p_order_id) for update;
  if not found then raise exception 'payment not found'; end if; -- rollback, Fintar akan retry
  if p.order_id::text is distinct from p_order_id or p.amount is distinct from p_amount or p.currency is distinct from p_currency then return 'mismatch'; end if;
  if p_type='payment.paid' then
    update payments set status='succeeded',provider_id=p_provider_id where id=p.id;
    update orders set status='paid',paid_at=coalesce(paid_at,now()) where id=p.order_id;
  elsif p.status='pending' and p_type in('payment.expired','payment.failed') then
    update payments set status=split_part(p_type,'.',2) where id=p.id;
    update orders set status=split_part(p_type,'.',2) where id=p.order_id and status='pending';
  end if;
  return 'applied';
end $$;
revoke all on function apply_payment_event from public,anon,authenticated;
grant execute on function apply_payment_event to service_role;
