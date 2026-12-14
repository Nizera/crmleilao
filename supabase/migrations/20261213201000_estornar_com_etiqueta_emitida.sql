-- Estornar movimentação mesmo com etiqueta emitida (pending/released,
-- ainda não postada): o item é desvinculado da etiqueta e sai do snapshot
-- dela; a etiqueta em si não é cancelada. Item já postado/entregue bloqueia
-- a operação inteira (nada é alterado). Adiar (change_report_items_shipping)
-- já desvinculava assim desde 20261209234500.
begin;

create or replace function public.unmove_report_items(p_lot_ids uuid[], p_issue_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  customer uuid;
  issue record;
  blocked record;
  lot record;
  unmoved_lots integer := 0;
  unmoved_issues integer := 0;
  affected_shipments uuid[] := '{}'::uuid[];
begin
  if public.has_staff_write() is not true then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if p_lot_ids is null or p_issue_ids is null
     or cardinality(p_lot_ids) + cardinality(p_issue_ids) not between 1 and 100
     or array_position(p_lot_ids, null) is not null
     or array_position(p_issue_ids, null) is not null
     or cardinality(p_lot_ids) <> (select count(distinct x) from unnest(p_lot_ids) x)
     or cardinality(p_issue_ids) <> (select count(distinct x) from unnest(p_issue_ids) x)
     or cardinality(p_lot_ids) + cardinality(p_issue_ids)
        <> (select count(distinct x) from unnest(p_lot_ids || p_issue_ids) x) then
    raise exception 'Selecione de 1 a 100 itens diferentes.';
  end if;
  if (select count(*) from public.lots where id = any(p_lot_ids)) <> cardinality(p_lot_ids)
     or (select count(*) from public.logistics_pending where id = any(p_issue_ids)) <> cardinality(p_issue_ids) then
    raise exception 'Um item não foi encontrado. Atualize o relatório.';
  end if;

  for customer in
    select customer_id from public.lots where id = any(p_lot_ids)
    union
    select customer_id from public.logistics_pending where id = any(p_issue_ids)
    order by 1
  loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(customer::text, 0));
  end loop;

  perform 1 from public.lots where id = any(p_lot_ids) order by id for update;
  perform 1 from public.logistics_pending where id = any(p_issue_ids) order by id for update;

  select l.code, l.title into blocked
  from public.lots l
  where l.id = any(p_lot_ids) and l.moved_at is not null and (
    l.shipped_at is not null
    or exists (
      select 1 from public.shipment_lots sl
      join public.shipments s on s.id = sl.shipment_id
      where sl.lot_id = l.id and s.status in ('posted', 'delivered')
    ))
  order by l.code limit 1;
  if found then
    raise exception 'Lote % · % já foi postado/entregue e não pode ter a movimentação estornada. Nenhum item foi alterado.',
      blocked.code, blocked.title;
  end if;

  select p.code, p.title into blocked
  from public.logistics_pending p
  join public.shipments s on s.id = p.shipment_id
  where p.id = any(p_issue_ids) and p.moved_at is not null
    and s.status in ('posted', 'delivered')
  order by p.code limit 1;
  if found then
    raise exception 'Item % · % já foi postado/entregue e não pode ter a movimentação estornada. Nenhum item foi alterado.',
      blocked.code, blocked.title;
  end if;

  -- Etiqueta emitida e não postada: desvincula os itens dela (a etiqueta
  -- continua existindo, mesmo se o pacote ficar vazio).
  select coalesce(array_agg(distinct sid), '{}'::uuid[]) into affected_shipments from (
    select sl.shipment_id as sid from public.shipment_lots sl
    join public.shipments s on s.id = sl.shipment_id
    where sl.lot_id = any(p_lot_ids) and s.status in ('pending', 'released')
    union
    select p.shipment_id from public.logistics_pending p
    join public.shipments s on s.id = p.shipment_id
    where p.id = any(p_issue_ids) and s.status in ('pending', 'released')
  ) u;
  perform 1 from public.shipments where id = any(affected_shipments) order by id for update;
  delete from public.shipment_lots sl using public.shipments s
   where s.id = sl.shipment_id and sl.lot_id = any(p_lot_ids)
     and s.status in ('pending', 'released');
  update public.logistics_pending p set shipment_id = null
   from public.shipments s
   where s.id = p.shipment_id and p.id = any(p_issue_ids)
     and s.status in ('pending', 'released');

  for lot in select id from public.lots where id = any(p_lot_ids) and moved_at is not null order by id loop
    perform public.reconcile_lot_items(lot.id,
      (select jsonb_agg(jsonb_build_object('stock_item_id', li.stock_item_id, 'qty', li.qty))
         from public.lot_items li where li.lot_id = lot.id), false);
    update public.lots set moved_at = null where id = lot.id;
    unmoved_lots := unmoved_lots + 1;
  end loop;

  for issue in select * from public.logistics_pending where id = any(p_issue_ids) and moved_at is not null order by customer_id, id loop
    if issue.source_kind = 'envelope' then
      perform public.handle_envelope_logistics(issue.id, 'reopen', null);
    elsif issue.source_kind = 'replacement' then
      perform public.handle_logistics_pending(issue.id, 'reopen', null);
    elsif issue.source_kind = 'raffle' then
      update public.logistics_pending set moved_at = null, moved_by = null where id = issue.id;
    else
      raise exception 'Tipo de item não disponível para estorno.';
    end if;
    unmoved_issues := unmoved_issues + 1;
  end loop;

  if cardinality(affected_shipments) > 0 then
    update public.shipments s
       set content_snapshot =
         (s.content_snapshot - 'lots' - 'logistics')
         || jsonb_build_object(
           'lots', coalesce((select jsonb_agg(x order by x->>'id')
                               from jsonb_array_elements(case when jsonb_typeof(s.content_snapshot->'lots') = 'array' then s.content_snapshot->'lots' else '[]'::jsonb end) x
                              where not coalesce(((x->>'id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' and (x->>'id')::uuid = any(p_lot_ids)), false)), '[]'::jsonb),
           'logistics', coalesce((select jsonb_agg(x order by x->>'id')
                                    from jsonb_array_elements(case when jsonb_typeof(s.content_snapshot->'logistics') = 'array' then s.content_snapshot->'logistics' else '[]'::jsonb end) x
                                   where not coalesce(((x->>'id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' and (x->>'id')::uuid = any(p_issue_ids)), false)), '[]'::jsonb))
     where s.id = any(affected_shipments)
       and s.status in ('pending', 'released')
       and jsonb_typeof(s.content_snapshot) = 'object';
  end if;

  return jsonb_build_object('lots', unmoved_lots, 'logistics', unmoved_issues, 'unmoved', unmoved_lots + unmoved_issues, 'unlinked_shipments', cardinality(affected_shipments));
end;
$$;

revoke all on function public.unmove_report_items(uuid[], uuid[]) from public, anon;
grant execute on function public.unmove_report_items(uuid[], uuid[]) to authenticated, service_role;

commit;
