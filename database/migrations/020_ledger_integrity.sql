-- A dated opening is an end-of-day snapshot. Legacy dates remain explicitly unknown.
alter table investment_accounts add column if not exists opening_as_of date;
alter table investment_accounts add column if not exists opening_revision integer not null default 0 check(opening_revision>=0);

alter table investment_entries drop constraint if exists investment_entries_kind_check;
alter table investment_entries add constraint investment_entries_kind_check
  check(kind in('buy','sell','dividend','share_adjustment','dividend_tax'));
alter table investment_entries drop constraint if exists investment_entries_check;
alter table investment_entries add constraint investment_entries_value_check check (
  (kind in('buy','sell') and shares is not null and price is not null and shares>0 and price>0 and amount is null)
  or (kind in('dividend','dividend_tax') and amount is not null and amount>0 and shares is null and price is null and fee=0)
  or (kind='share_adjustment' and shares is not null and shares<>0 and price is null and amount is null and fee=0)
);

create table investment_opening_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  stock_id uuid not null references stocks(id),
  request_id uuid not null,
  input_hash text not null,
  previous_value jsonb not null,
  new_value jsonb not null,
  reason text not null,
  created_at timestamptz not null default now(),
  unique(user_id,request_id)
);
create index investment_opening_changes_user_stock_idx on investment_opening_changes(user_id,stock_id,created_at desc);
