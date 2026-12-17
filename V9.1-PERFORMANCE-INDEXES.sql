-- Optional indexes for the existing TUM PA GUAY schema (V9.1).
-- Back up first. Run during a quiet period: building indexes can temporarily block writes.
-- Does not change any sales, prices, payments, VAT, or authorization rules.
begin;
set local lock_timeout = '5s';
create index if not exists idx_tpg_active_orders_opened_id
  on public.orders (opened_at desc, id)
  where status in ('open','ready_to_pay');
create index if not exists idx_tpg_order_items_order_created
  on public.order_items (order_id, created_at);
create index if not exists idx_tpg_paid_table_closed_id
  on public.orders (table_number, closed_at desc, id)
  where status = 'paid';
commit;
