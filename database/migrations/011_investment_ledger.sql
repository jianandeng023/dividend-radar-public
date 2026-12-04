-- Existing position snapshots become an explicit opening balance; subsequent entries are append-only.
create table if not exists investment_accounts (
  user_id uuid not null references profiles(id) on delete cascade,
  stock_id uuid not null references stocks(id) on delete cascade,
  opening_shares numeric(20,4) not null default 0 check (opening_shares >= 0),
  opening_average_cost numeric(20,8) check (opening_average_cost >= 0),
  target_amount numeric(20,2) check (target_amount >= 0),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (user_id, stock_id)
);
insert into investment_accounts (user_id,stock_id,opening_shares,opening_average_cost,target_amount)
select user_id,stock_id,shares,average_cost,target_amount from positions on conflict do nothing;
create table if not exists investment_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  stock_id uuid not null references stocks(id) on delete cascade,
  request_id uuid not null,
  kind text not null check (kind in ('buy','sell','dividend')),
  occurred_on date not null,
  shares numeric(20,4), price numeric(20,8), fee numeric(20,2) not null default 0 check (fee >= 0),
  amount numeric(20,2), note text,
  alert_id uuid references alert_history(id) on delete set null,
  created_at timestamptz not null default now(),
  sequence_at timestamptz not null default now(),
  voided_at timestamptz, void_reason text,
  replaces_entry_id uuid references investment_entries(id),
  unique (user_id,request_id),
  foreign key (user_id,stock_id) references investment_accounts(user_id,stock_id),
  check ((kind in ('buy','sell') and shares > 0 and price > 0 and amount is null)
    or (kind = 'dividend' and amount > 0 and shares is null and price is null and fee = 0))
);
create index if not exists investment_entries_user_stock_date_idx on investment_entries(user_id,stock_id,occurred_on,sequence_at,created_at);
create table if not exists investment_imports (
  user_id uuid not null references profiles(id) on delete cascade,
  request_id uuid not null, content_hash text not null, imported integer not null,
  created_at timestamptz not null default now(),
  primary key (user_id,request_id), unique (user_id,content_hash)
);
