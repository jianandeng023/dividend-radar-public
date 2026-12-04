-- An enabled row without a group represents a followed, ungrouped stock.
alter table public.watchlist_stocks alter column watchlist_id drop not null;
create unique index watchlist_stocks_ungrouped_unique
  on public.watchlist_stocks(user_id, stock_id) where watchlist_id is null;

-- Opaque, short-lived server snapshots; never accept restore state from a client.
create table public.watchlist_undo_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stock_id uuid not null references public.stocks(id) on delete cascade,
  before_state jsonb not null,
  after_state jsonb not null,
  expires_at timestamptz not null default now() + interval '30 seconds',
  created_at timestamptz not null default now()
);
create index watchlist_undo_actions_user_expiry_idx on public.watchlist_undo_actions(user_id, expires_at);
