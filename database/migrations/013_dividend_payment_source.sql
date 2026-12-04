-- Keep the evidence for an independently verified cash payment date.
alter table public.dividend_events add column if not exists payment_date_source_url text;
