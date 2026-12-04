-- Notification channels and an at-least-once delivery queue.
-- Alert history rows and their delivery rows are written in the same transaction
-- by PostgresMonitorRepository.saveAlertTransition.

create table if not exists public.notification_channels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  channel text not null check (channel in ('email', 'wecom_app', 'wecom_webhook', 'serverchan', 'bark')),
  target text not null check (length(target) between 1 and 512),
  enabled boolean not null default true,
  min_level text not null default 'triggered' check (min_level in ('approaching', 'triggered')),
  created_at timestamptz not null default now(),
  unique (user_id, channel, target)
);

create index if not exists notification_channels_user_enabled_idx
  on public.notification_channels (user_id, enabled);

create table if not exists public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  alert_history_id uuid not null references public.alert_history(id) on delete cascade,
  channel_id uuid references public.notification_channels(id) on delete set null,
  channel text not null check (channel in ('email', 'wecom_app', 'wecom_webhook', 'serverchan', 'bark')),
  target text not null,
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'dead', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  last_error text,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (alert_history_id, channel, target)
);

create index if not exists notification_deliveries_status_next_idx
  on public.notification_deliveries (status, next_attempt_at);

create index if not exists notification_deliveries_user_created_idx
  on public.notification_deliveries (user_id, created_at desc);
