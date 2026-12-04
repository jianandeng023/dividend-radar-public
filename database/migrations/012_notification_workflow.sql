alter table notification_channels
  add column tested_at timestamptz,
  add column confirmed_at timestamptz;
alter table alert_history add column snoozed_until timestamptz;
create index alert_history_snoozed_idx on alert_history(user_id, snoozed_until) where resolution = 'later';
