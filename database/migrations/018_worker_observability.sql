-- Runtime telemetry only. Business history and financial records are untouched.
alter table public.worker_runs drop constraint if exists worker_runs_status_check;
alter table public.worker_runs add constraint worker_runs_status_check
  check (status in ('running', 'ok', 'partial', 'failed'));
alter table public.worker_runs add column if not exists started_at timestamptz;
alter table public.worker_runs add column if not exists finished_at timestamptz;
update public.worker_runs set started_at = created_at - duration_ms * interval '1 millisecond', finished_at = created_at
  where started_at is null;
alter table public.worker_runs alter column started_at set default now();
alter table public.worker_runs alter column started_at set not null;

create table if not exists public.worker_task_status (
  task text primary key,
  run_id bigint references public.worker_runs(id) on delete set null,
  status text not null check (status in ('running', 'ok', 'partial', 'failed')),
  detail jsonb not null default '{}'::jsonb,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  started_at timestamptz not null,
  finished_at timestamptz,
  last_success_at timestamptz,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  expected_interval_ms integer not null check (expected_interval_ms > 0),
  timeout_ms integer not null check (timeout_ms > 0)
);
insert into public.worker_task_status(task,run_id,status,detail,duration_ms,started_at,finished_at,last_success_at,consecutive_failures,expected_interval_ms,timeout_ms)
select latest.task,latest.id,latest.status,'{}'::jsonb,latest.duration_ms,latest.started_at,latest.finished_at,
  (select max(finished_at) from public.worker_runs r where r.task=latest.task and r.status='ok'),
  case when latest.status='ok' then 0 else 1 end,
  case latest.task when 'notification-delivery' then 60000 when 'refresh-jobs' then 10000 else 900000 end,
  case latest.task when 'notification-delivery' then 300000 when 'refresh-jobs' then 600000 else 720000 end
from (select distinct on(task) * from public.worker_runs order by task,created_at desc,id desc) latest
on conflict(task) do nothing;
create index if not exists worker_runs_retention_idx on public.worker_runs(created_at,id);
create index if not exists refresh_jobs_retention_idx on public.refresh_jobs(finished_at,id) where status in ('done','failed');
create index if not exists experience_events_retention_idx on public.experience_events(created_at,id);
