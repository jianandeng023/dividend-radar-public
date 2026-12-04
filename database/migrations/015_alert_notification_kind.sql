-- Legacy history only preserves an event title for ServerChan. Leave other
-- records unknown instead of inventing an alert type from the message body.
alter table public.alert_history add column notification_kind text
  check (notification_kind is null or notification_kind in ('approaching', 'triggered'));

with identified as (
  select h.id,
    bool_or(d.payload->>'title' ~ '接近.*买入区$') as has_approach,
    bool_or(d.payload->>'title' ~ '进入.*买入区$') as has_trigger
  from public.alert_history h
  join public.notification_deliveries d on d.alert_history_id=h.id and d.user_id=h.user_id
    and d.channel='serverchan'
  group by h.id
)
update public.alert_history h
set notification_kind = case
  when i.has_approach and not i.has_trigger then 'approaching'
  when i.has_trigger and not i.has_approach then 'triggered'
  else null end
from identified i where i.id=h.id and (i.has_approach or i.has_trigger);

create index alert_history_approach_daily_idx
  on public.alert_history(user_id, stock_id, buy_level_id, triggered_at)
  where notification_kind is null or notification_kind = 'approaching';

-- Old queues may already contain repeated, clearly identified approach alerts.
-- Keep the earliest sent/sending delivery, or the earliest queued attempt, per
-- channel and target. Unknown legacy events and triggered alerts are untouched.
with ranked as (
  select d.id, row_number() over (
    partition by h.user_id, h.stock_id, h.buy_level_id,
      (h.triggered_at at time zone 'Asia/Shanghai')::date, d.channel, d.target
    order by case when d.status = 'sent' then 0 when d.status = 'sending' then 1 else 2 end,
      h.triggered_at, d.created_at, d.id
  ) as position
  from public.notification_deliveries d
  join public.alert_history h on h.id=d.alert_history_id and h.user_id=d.user_id
  where h.notification_kind='approaching' and h.buy_level_id is not null
    and (h.triggered_at at time zone 'Asia/Shanghai')::date = (now() at time zone 'Asia/Shanghai')::date
    and d.status in ('sent', 'sending', 'pending', 'failed')
)
update public.notification_deliveries d
set status='skipped', last_error='同一档位今日已安排接近提醒', updated_at=now()
from ranked r where d.id=r.id and r.position > 1 and d.status in ('pending','failed');
