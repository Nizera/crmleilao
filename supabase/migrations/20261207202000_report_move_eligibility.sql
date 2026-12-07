begin;

-- PEN-0FAE79230C foi lançado como prêmio de "Sorteio live", sem unidade,
-- compra ou valor, mas classificado como pacotinho comprado. Nessa classe a
-- separação exige compra paga vinculada, então o item bloqueava a seleção.
-- O reparo é estreito e só roda se todos os sinais continuarem presentes.
update public.logistics_pending p
set source_kind = 'replacement'
where p.code = 'PEN-0FAE79230C'
  and p.title = 'Kylian Mbappé — Prata'
  and p.reason = 'Sorteio live'
  and p.source_kind = 'envelope'
  and p.shipping_declared_value = 0
  and p.moved_at is null
  and p.shipment_id is null
  and p.cancelled_at is null
  and not exists (
    select 1 from public.envelope_units u where u.logistics_id = p.id
  );

-- Pré-valida a seleção inteira com o item e o motivo antes de debitar estoque
-- ou movimentar qualquer vizinho. A transação continua atômica.
create or replace function public.move_report_items_to_boxes(p_lot_ids uuid[],p_issue_ids uuid[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare customer uuid; issue record; blocked record; moved_lots integer:=0; moved_issues integer:=0;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 if p_lot_ids is null or p_issue_ids is null or cardinality(p_lot_ids)+cardinality(p_issue_ids) not between 1 and 100
  or array_position(p_lot_ids,null) is not null or array_position(p_issue_ids,null) is not null
  or cardinality(p_lot_ids)<>(select count(distinct x) from unnest(p_lot_ids) x)
  or cardinality(p_issue_ids)<>(select count(distinct x) from unnest(p_issue_ids) x) then raise exception 'Selecione de 1 a 100 itens diferentes.';end if;
 if (select count(*) from public.lots where id=any(p_lot_ids))<>cardinality(p_lot_ids)
  or (select count(*) from public.logistics_pending where id=any(p_issue_ids))<>cardinality(p_issue_ids) then raise exception 'Um item não foi encontrado. Atualize o relatório.';end if;
 for customer in select customer_id from public.lots where id=any(p_lot_ids)
  union select customer_id from public.logistics_pending where id=any(p_issue_ids) order by 1 loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(customer::text,0));
 end loop;

 select l.code,l.title,l.status::text status into blocked
 from public.lots l
 where l.id=any(p_lot_ids) and (l.status<>'paid' or l.moved_at is not null)
 order by l.code limit 1;
 if found then
  raise exception 'Lote % · % não está disponível para movimentação (situação: %). Nenhum item foi alterado.',
   blocked.code,blocked.title,blocked.status;
 end if;

 select p.code,p.title,p.source_kind into blocked
 from public.logistics_pending p
 where p.id=any(p_issue_ids)
   and (
     p.cancelled_at is not null
     or p.source_kind not in ('raffle','envelope','replacement')
     or (p.source_kind='envelope' and not exists(
       select 1 from public.envelope_units u
       join public.envelope_orders o on o.id=u.order_id
       where u.logistics_id=p.id and o.status='paid'))
     or (p.source_kind='raffle' and not exists(
       select 1 from public.raffle_awards a
       join public.raffle_orders o on o.id=a.order_id
       where a.logistics_id=p.id and o.status='paid'))
   )
 order by p.code limit 1;
 if found then
  if blocked.source_kind='envelope' then
   raise exception 'Confira o pagamento desta figurinha antes de separar: % · % não tem compra paga vinculada. Nenhum item foi alterado.',
    blocked.code,blocked.title;
  elsif blocked.source_kind='raffle' then
   raise exception 'Confira o pagamento do prêmio antes da separação: % · % não tem cota paga vinculada. Nenhum item foi alterado.',
    blocked.code,blocked.title;
  else
   raise exception 'Item % · % não está disponível para movimentação. Nenhum item foi alterado.',
    blocked.code,blocked.title;
  end if;
 end if;

 if cardinality(p_lot_ids)>0 then moved_lots:=public.move_lots_to_customer_boxes(p_lot_ids);end if;
 for issue in select * from public.logistics_pending where id=any(p_issue_ids) order by customer_id,id loop
  if issue.source_kind='raffle' then
   perform public.box_raffle_award(issue.id,coalesce(issue.shipping_declared_value,0));
  elsif issue.source_kind='envelope' then
   perform public.handle_envelope_logistics(issue.id,'box',null);
  elsif issue.source_kind='replacement' then
   perform public.handle_logistics_pending(issue.id,'box',null);
  else raise exception 'Tipo de item não disponível para separação.';end if;
  if issue.moved_at is null then moved_issues:=moved_issues+1;end if;
 end loop;
 return jsonb_build_object('lots',moved_lots,'logistics',moved_issues,'moved',moved_lots+moved_issues);
end; $$;
revoke all on function public.move_report_items_to_boxes(uuid[],uuid[]) from public,anon;
grant execute on function public.move_report_items_to_boxes(uuid[],uuid[]) to authenticated;

commit;
