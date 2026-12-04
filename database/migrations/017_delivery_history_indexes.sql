-- Stable, user-scoped keyset pagination, including status-filtered history.
create index if not exists notification_deliveries_user_created_id_idx
  on public.notification_deliveries (user_id, created_at desc, id desc);
create index if not exists notification_deliveries_user_status_created_id_idx
  on public.notification_deliveries (user_id, status, created_at desc, id desc);
