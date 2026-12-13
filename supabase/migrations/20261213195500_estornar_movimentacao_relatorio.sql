-- Estornar movimentação do relatório em lote (seleção múltipla).
-- Volta lotes/pendências movimentados para "a separar", devolvendo o
-- estoque baixado dos lotes. Item vinculado a etiqueta ou já postado
-- bloqueia a operação inteira (nada é alterado).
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
      where sl.lot_id = l.id and s.status in ('pending', 'released', 'posted', 'delivered')
    ))
  order by l.code limit 1;
  if found then
    raise exception 'Lote % · % está em etiqueta ou já foi postado. Cancele a etiqueta antes de estornar a movimentação. Nenhum item foi alterado.',
      blocked.code, blocked.title;
  end if;

  select p.code, p.title into blocked
  from public.logistics_pending p
  where p.id = any(p_issue_ids) and p.moved_at is not null and p.shipment_id is not null
  order by p.code limit 1;
  if found then
    raise exception 'Item % · % está vinculado a uma etiqueta. Cancele a etiqueta antes de estornar a movimentação. Nenhum item foi alterado.',
      blocked.code, blocked.title;
  end if;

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

  return jsonb_build_object('lots', unmoved_lots, 'logistics', unmoved_issues, 'unmoved', unmoved_lots + unmoved_issues);
end;
$$;

revoke all on function public.unmove_report_items(uuid[], uuid[]) from public, anon;
grant execute on function public.unmove_report_items(uuid[], uuid[]) to authenticated, service_role;

commit;
