-- Stable keyset pagination and compact active-ledger replay. Financial history is retained.
create index if not exists investment_entries_user_order_idx
  on investment_entries(user_id,occurred_on desc,sequence_at desc,created_at desc,id desc);
create index if not exists investment_entries_active_replay_idx
  on investment_entries(user_id,occurred_on,sequence_at,created_at,id) where voided_at is null;
