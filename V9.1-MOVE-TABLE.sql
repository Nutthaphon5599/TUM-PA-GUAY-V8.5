-- Install once on the existing Supabase database, after backup.
-- Only creates a new RPC. Existing orders, order_items and payments are not modified by installation.
begin;
create or replace function public.v91_move_table(
  p_order_id uuid, p_source_table_id uuid, p_target_table_id uuid,
  p_expected_updated_at timestamptz, p_device_id text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o public.orders%rowtype;
  t public.restaurant_tables%rowtype;
  l public.pos_table_locks%rowtype;
  k uuid;
  target_number integer;
begin
  if auth.uid() is null or not public.is_active_admin() then raise exception 'Not authorized'; end if;
  if p_order_id is null or p_source_table_id is null or p_target_table_id is null or p_source_table_id=p_target_table_id or p_expected_updated_at is null or nullif(trim(p_device_id),'') is null then raise exception 'Invalid table transfer'; end if;
  -- Lock both tables in a stable order, then the matching lock rows.
  for k in select unnest(array[p_source_table_id,p_target_table_id]) order by 1 loop
    select * into t from public.restaurant_tables where id=k for update;
    if not found or not t.active then raise exception 'Table unavailable'; end if;
    if k=p_target_table_id then target_number:=t.table_number; end if;
  end loop;
  for k in select unnest(array[p_source_table_id,p_target_table_id]) order by 1 loop
    -- Reserve missing rows for the duration of this transaction only.
    insert into public.pos_table_locks(table_id,device_id,device_label,user_id,locked_at,expires_at)
      values(k,p_device_id,'Table transfer',auth.uid(),now(),now()) on conflict(table_id) do nothing;
    select * into l from public.pos_table_locks where table_id=k for update;
    if l.expires_at>clock_timestamp() and (k=p_target_table_id or l.device_id is distinct from p_device_id or l.user_id is distinct from auth.uid()) then
      raise exception 'Table locked by an active device';
    end if;
  end loop;
  select * into o from public.orders where id=p_order_id for update;
  if not found or o.table_id is distinct from p_source_table_id or o.status not in ('open','ready_to_pay') or o.updated_at is distinct from p_expected_updated_at then raise exception 'Bill changed; refresh and select again'; end if;
  if exists(select 1 from public.payments where order_id=o.id) then raise exception 'Payment already exists; review manually'; end if;
  if exists(select 1 from public.orders where table_id=p_target_table_id and status in ('open','ready_to_pay')) then raise exception 'Destination already has an active bill'; end if;
  -- Preserve order ID, bill number, items, totals and tax. Old check bill must be reprinted.
  update public.orders set table_id=p_target_table_id,table_number=target_number,status='open'
    where id=o.id returning * into o;
  delete from public.pos_table_locks where table_id in (p_source_table_id,p_target_table_id) and expires_at<=now();
  return to_jsonb(o);
end $$;
revoke all on function public.v91_move_table(uuid,uuid,uuid,timestamptz,text) from public,anon;
grant execute on function public.v91_move_table(uuid,uuid,uuid,timestamptz,text) to authenticated;
commit;
notify pgrst, 'reload schema';
