-- Async refresh jobs (replacing synchronous HTTP refreshes) and worker run telemetry.
-- One active job per user/kind is enforced by a partial unique index.

create table if not exists public.refresh_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('quotes', 'dividends')),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'failed')),
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create unique index if not exists refresh_jobs_one_active_per_user_kind
  on public.refresh_jobs (user_id, kind) where status in ('pending', 'running');
create index if not exists refresh_jobs_user_created_idx
  on public.refresh_jobs (user_id, created_at desc);

create table if not exists public.worker_runs (
  id bigserial primary key,
  task text not null,
  status text not null check (status in ('ok', 'failed')),
  detail jsonb not null default '{}'::jsonb,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists worker_runs_task_created_idx
  on public.worker_runs (task, created_at desc);
