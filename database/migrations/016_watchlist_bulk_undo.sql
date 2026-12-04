-- A short-lived, user-scoped snapshot for one atomic batch of group edits.
create table public.watchlist_bulk_undo_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  before_state jsonb not null,
  after_state jsonb not null,
  expires_at timestamptz not null default clock_timestamp() + interval '30 seconds',
  created_at timestamptz not null default now()
);
create index watchlist_bulk_undo_actions_user_expiry_idx
  on public.watchlist_bulk_undo_actions(user_id, expires_at);
