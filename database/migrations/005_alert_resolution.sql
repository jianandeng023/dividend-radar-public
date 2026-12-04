-- Reminders become tasks: every triggered signal has an explicit outcome.
-- read_at stays as a separate "seen" flag so the two concerns do not collide.

alter table public.alert_history
  add column if not exists resolution text not null default 'pending'
    check (resolution in ('pending', 'executed', 'dismissed', 'later')),
  add column if not exists resolution_note text,
  add column if not exists resolved_at timestamptz;

create index if not exists alert_history_user_resolution_idx
  on public.alert_history (user_id, resolution, triggered_at desc);
