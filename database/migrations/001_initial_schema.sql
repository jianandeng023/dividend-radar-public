-- PostgreSQL business schema. User IDs are preserved when importing existing data.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);

create table if not exists public.stocks (
  id uuid primary key default gen_random_uuid(),
  symbol text not null check (symbol ~ '^[0-9]{6}$'),
  exchange text not null check (exchange in ('SH', 'SZ')),
  name text,
  sector text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (symbol, exchange)
);

create table if not exists public.watchlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  sort_order integer not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name),
  unique (id, user_id)
);

create table if not exists public.watchlist_stocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  watchlist_id uuid not null,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  enabled boolean not null default true,
  sort_order integer not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, watchlist_id, stock_id),
  foreign key (watchlist_id, user_id)
    references public.watchlists(id, user_id) on delete cascade
);

create table if not exists public.dividend_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  auto_dps numeric(20, 8) check (auto_dps is null or auto_dps >= 0),
  sustainable_dps numeric(20, 8) check (sustainable_dps is null or sustainable_dps > 0),
  dps_source text not null default 'manual'
    check (dps_source in ('manual', 'semi_automatic', 'akshare')),
  dps_note text,
  dps_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, stock_id),
  unique (id, user_id, stock_id)
);

create table if not exists public.buy_levels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 40),
  target_yield numeric(12, 8) not null check (target_yield > 0),
  target_amount numeric(20, 2) not null check (target_amount > 0),
  sort_order integer not null default 0 check (sort_order >= 0),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, stock_id, name),
  unique (id, user_id, stock_id),
  foreign key (user_id, stock_id)
    references public.dividend_profiles(user_id, stock_id) on delete cascade
);

create table if not exists public.positions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  shares numeric(20, 4) not null default 0 check (shares >= 0),
  average_cost numeric(20, 8) check (average_cost is null or average_cost >= 0),
  target_amount numeric(20, 2) check (target_amount is null or target_amount >= 0),
  note text,
  updated_at timestamptz not null default now(),
  unique (user_id, stock_id)
);

create table if not exists public.alert_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  buy_level_id uuid not null,
  state text not null default 'waiting'
    check (state in ('waiting', 'approaching', 'triggered', 'rearmed')),
  last_yield numeric(12, 8) check (last_yield is null or last_yield >= 0),
  last_triggered_at timestamptz,
  rearmed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (user_id, stock_id, buy_level_id),
  foreign key (buy_level_id, user_id, stock_id)
    references public.buy_levels(id, user_id, stock_id) on delete cascade
);

create table if not exists public.alert_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  buy_level_id uuid references public.buy_levels(id) on delete set null,
  price numeric(20, 8) not null check (price > 0),
  dividend_yield numeric(12, 8) not null check (dividend_yield >= 0),
  sustainable_dps numeric(20, 8) not null check (sustainable_dps > 0),
  message text not null,
  quote_source text not null check (quote_source in ('tencent', 'sina', 'tencent+sina')),
  triggered_at timestamptz not null default now()
);

create table if not exists public.quote_snapshots (
  id uuid primary key default gen_random_uuid(),
  stock_id uuid not null references public.stocks(id) on delete cascade,
  price numeric(20, 8) not null check (price > 0),
  quote_source text not null check (quote_source in ('tencent', 'sina')),
  quoted_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists watchlists_user_sort_order_idx
  on public.watchlists (user_id, sort_order);
create index if not exists watchlist_stocks_user_watchlist_sort_order_idx
  on public.watchlist_stocks (user_id, watchlist_id, sort_order);
create index if not exists dividend_profiles_user_stock_idx
  on public.dividend_profiles (user_id, stock_id);
create index if not exists buy_levels_user_stock_enabled_yield_idx
  on public.buy_levels (user_id, stock_id, enabled, target_yield);
create index if not exists positions_user_stock_idx
  on public.positions (user_id, stock_id);
create index if not exists alert_states_user_stock_state_idx
  on public.alert_states (user_id, stock_id, state);
create index if not exists alert_history_user_triggered_at_idx
  on public.alert_history (user_id, triggered_at desc);
create index if not exists quote_snapshots_stock_quoted_at_idx
  on public.quote_snapshots (stock_id, quoted_at desc);

drop trigger if exists set_stocks_updated_at on public.stocks;
create trigger set_stocks_updated_at
  before update on public.stocks
  for each row execute function public.set_updated_at();
drop trigger if exists set_watchlists_updated_at on public.watchlists;
create trigger set_watchlists_updated_at
  before update on public.watchlists
  for each row execute function public.set_updated_at();
drop trigger if exists set_watchlist_stocks_updated_at on public.watchlist_stocks;
create trigger set_watchlist_stocks_updated_at
  before update on public.watchlist_stocks
  for each row execute function public.set_updated_at();
drop trigger if exists set_dividend_profiles_updated_at on public.dividend_profiles;
create trigger set_dividend_profiles_updated_at
  before update on public.dividend_profiles
  for each row execute function public.set_updated_at();
drop trigger if exists set_buy_levels_updated_at on public.buy_levels;
create trigger set_buy_levels_updated_at
  before update on public.buy_levels
  for each row execute function public.set_updated_at();
drop trigger if exists set_positions_updated_at on public.positions;
create trigger set_positions_updated_at
  before update on public.positions
  for each row execute function public.set_updated_at();
drop trigger if exists set_alert_states_updated_at on public.alert_states;
create trigger set_alert_states_updated_at
  before update on public.alert_states
  for each row execute function public.set_updated_at();

alter table public.alert_history
  add column if not exists read_at timestamptz;

create index if not exists alert_history_user_read_triggered_at_idx
  on public.alert_history (user_id, read_at, triggered_at desc);
