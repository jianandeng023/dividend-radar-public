-- A definitively rejected request must stay rejected even if the ledger changes later.
create table if not exists investment_request_rejections (
  user_id uuid not null references profiles(id) on delete cascade,
  kind text not null check (kind in ('opening', 'entry', 'receipt')),
  request_id uuid not null,
  rejection jsonb not null,
  primary key (user_id, kind, request_id)
);
