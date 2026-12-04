-- Password hashes are nullable so imported accounts can be activated separately.

create table app_users (
  id uuid primary key references profiles(id) on delete cascade,
  email text not null,
  password_hash text,
  created_at timestamptz not null default now(),
  check (email = lower(trim(email))),
  check (length(email) between 3 and 254)
);

create unique index app_users_email_unique on app_users (email);

create table app_sessions (
  sid varchar not null primary key,
  sess json not null,
  expire timestamptz not null
);

create index app_sessions_expire_idx on app_sessions (expire);
