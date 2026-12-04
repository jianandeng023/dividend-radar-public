-- Lightweight, session-scoped product telemetry for the experience loops.
-- No third-party analytics service is involved.

create table if not exists public.experience_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  event text not null check (length(event) between 1 and 64),
  properties jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists experience_events_user_created_idx
  on public.experience_events (user_id, created_at desc);
