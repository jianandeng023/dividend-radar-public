-- Historical market evidence is shared; estimates and errors remain user scoped.
alter table public.dividend_profiles add column if not exists dps_basis text;
alter table public.dividend_profiles add column if not exists dps_years integer[] not null default '{}';
alter table public.dividend_profiles add column if not exists dps_missing_years integer[] not null default '{}';
alter table public.dividend_profiles add column if not exists dps_refresh_error text;
alter table public.dividend_profiles add column if not exists dps_attempted_at timestamptz;

create table if not exists public.dividend_events (
  id uuid primary key default gen_random_uuid(),
  stock_id uuid not null references public.stocks(id) on delete cascade,
  per_share numeric(20,8) not null check (per_share >= 0),
  ex_dividend_date date not null,
  record_date date,
  payment_date date,
  source text not null,
  source_url text not null,
  fetched_at timestamptz not null default now(),
  is_current boolean not null default true,
  unique(stock_id, ex_dividend_date, per_share, source)
);
create index if not exists dividend_events_stock_date_idx on public.dividend_events(stock_id, ex_dividend_date desc);

create table if not exists public.dividend_estimate_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  previous_dps numeric(20,8),
  new_dps numeric(20,8) not null check (new_dps > 0),
  basis text not null,
  note text not null,
  changed_at timestamptz not null default now()
);
create index if not exists dividend_changes_user_date_idx on public.dividend_estimate_changes(user_id, changed_at desc);
