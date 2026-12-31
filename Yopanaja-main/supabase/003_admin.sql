create table admins(user_id uuid primary key references auth.users on delete cascade);
create table audit_log(id bigint generated always as identity primary key, admin_id uuid not null, action text not null, target text not null, created_at timestamptz not null default now());
alter table admins enable row level security;
alter table audit_log enable row level security;
