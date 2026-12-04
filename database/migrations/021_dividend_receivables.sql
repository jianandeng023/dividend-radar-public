-- One receipt per economic distribution, independent of provider revision ids/amounts.
create table if not exists dividend_receipts (
  user_id uuid not null references profiles(id) on delete cascade,
  stock_id uuid not null references stocks(id) on delete cascade,
  ex_dividend_date date not null,
  root_entry_id uuid not null references investment_entries(id) on delete cascade,
  confirmed_record_date date not null,
  confirmed_payment_date date,
  confirmed_per_share numeric(30,8) not null,
  confirmed_eligible_shares numeric(20,4) not null,
  confirmed_expected_amount numeric(40,2) not null,
  confirmed_at timestamptz not null default now(),
  primary key (user_id,stock_id,ex_dividend_date),
  unique(root_entry_id),
  foreign key (user_id,stock_id) references investment_accounts(user_id,stock_id)
);
create index if not exists dividend_receipts_user_date_idx on dividend_receipts(user_id,ex_dividend_date desc,stock_id desc);
create table if not exists dividend_receipt_requests (
  user_id uuid not null references profiles(id) on delete cascade,
  request_id uuid not null,
  input_hash text not null,
  entry_id uuid not null references investment_entries(id) on delete cascade,
  stock_id uuid not null references stocks(id) on delete cascade,
  ex_dividend_date date not null,
  created_at timestamptz not null default now(),
  primary key(user_id,request_id)
);
