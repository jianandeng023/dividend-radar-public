alter table public.profiles
  add column display_name text check (display_name is null or char_length(display_name) between 1 and 32),
  add column avatar bytea check (avatar is null or octet_length(avatar) <= 262144);
