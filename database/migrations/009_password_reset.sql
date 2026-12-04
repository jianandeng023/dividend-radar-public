alter table public.app_users
  add column auth_version integer not null default 0;

create table public.password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index password_reset_tokens_user_created_idx
  on public.password_reset_tokens (user_id, created_at desc);
