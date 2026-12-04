alter table public.watchlists add column color text;

with ordered_groups as (
  select id, row_number() over (partition by user_id order by sort_order, id) - 1 as color_index
    from public.watchlists
)
update public.watchlists as w
   set color = (array['#e8cbd5', '#f1dbc8', '#eee5c7', '#d3e8d9', '#cce5e5', '#d4e3f2', '#ddd9f1', '#e8d4ed'])[(ordered_groups.color_index % 8 + 1)::integer]
  from ordered_groups
 where w.id = ordered_groups.id;

alter table public.watchlists
  alter column color set default '#e8cbd5',
  alter column color set not null,
  add constraint watchlists_color_format check (color ~ '^#[0-9a-fA-F]{6}$');
