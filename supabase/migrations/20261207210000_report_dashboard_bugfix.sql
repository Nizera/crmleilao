-- Limpa de bugs do relatório de separação e do dashboard de Pacotinhos.
-- Dashboard: "review" retém somente pacote já confirmado (paid_at), pois é
-- esse valor que entrou no bruto; frete em review não reduz o líquido dos
-- pacotes nem entra no frete líquido até sair da análise.
create or replace function public.envelope_dashboard_window(p_from timestamptz,p_to timestamptz) returns jsonb
language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents) filter(where kind='pack' and paid_at is not null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null),0),
 'freight_cents',coalesce(sum(amount_cents-fee_cents-refunded_cents) filter(where kind='freight' and paid_at is not null and status in('paid','refunded')),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid'),0),
 'orders',count(*) filter(where kind='pack' and status='paid'),
 'review_cents',coalesce(sum(amount_cents) filter(where kind='pack' and status='review' and paid_at is not null),0),
 'opened',(select count(*) from public.envelope_units where opened_at>=p_from and opened_at<p_to),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select rarity,count(*) quantity from public.envelope_units where opened_at>=p_from and opened_at<p_to group by rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from and coalesce(paid_at,created_at)<p_to;
$$;
revoke all on function public.envelope_dashboard_window(timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.envelope_dashboard_window(timestamptz,timestamptz) to service_role;

-- Adiamento idempotente por solicitação do cliente (p_request_id vira o
-- batch_id da auditoria); repetir a mesma solicitação não pula outro envio.
create or replace function public.postpone_report_items(
  p_lot_ids uuid[],
  p_issue_ids uuid[],
  p_store_ids uuid[],
  p_reason text,
  p_responsible text,
  p_request_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch uuid := coalesce(p_request_id, gen_random_uuid());
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_responsible text := btrim(coalesce(p_responsible, ''));
  v_total integer;
  v_linked integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_affected_shipments uuid[] := '{}'::uuid[];
  v_customer uuid;
  rec record;
  v_ship_id uuid;
  v_ship_code text;
  v_ship_status text;
  v_ship_batch date;
  v_ship_customer uuid;
  v_from date;
  v_to date;
  v_active_shipments integer;
begin
  if public.has_staff_write() is not true then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if length(v_reason) not between 3 and 500 then
    raise exception 'Informe o motivo do adiamento.';
  end if;
  if length(v_responsible) not between 2 and 120 then
    raise exception 'Informe o nome do responsável pelo adiamento.';
  end if;
  if p_lot_ids is null or p_issue_ids is null or p_store_ids is null then
    raise exception 'Selecione de 1 a 100 itens diferentes para adiar.';
  end if;
  v_total := cardinality(p_lot_ids) + cardinality(p_issue_ids) + cardinality(p_store_ids);
  if v_total not between 1 and 100
     or array_position(p_lot_ids, null) is not null
     or array_position(p_issue_ids, null) is not null
     or array_position(p_store_ids, null) is not null
     or cardinality(p_lot_ids) <> (select count(distinct x) from unnest(p_lot_ids) x)
     or cardinality(p_issue_ids) <> (select count(distinct x) from unnest(p_issue_ids) x)
     or cardinality(p_store_ids) <> (select count(distinct x) from unnest(p_store_ids) x)
     or v_total <> (select count(distinct x) from unnest(p_lot_ids || p_issue_ids || p_store_ids) x) then
    raise exception 'Selecione de 1 a 100 itens diferentes para adiar.';
  end if;
  -- Idempotência: repetir a mesma solicitação (duplo clique, retry após
  -- resposta perdida) retorna o resultado já gravado, sem adiar de novo.
  if p_request_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('postpone:' || p_request_id::text, 0));
    if exists (select 1 from public.report_shipment_postponements where batch_id = p_request_id) then
      if (select count(*) from public.report_shipment_postponements where batch_id = p_request_id) <> v_total
         or exists (
           select 1 from public.report_shipment_postponements a
            where a.batch_id = p_request_id
              and (a.created_by is distinct from auth.uid()
                   or a.reason <> v_reason
                   or a.responsible_name <> v_responsible
                   or not (
                     (a.item_kind = 'lot' and a.item_id = any(p_lot_ids))
                     or (a.item_kind in ('raffle','envelope','replacement') and a.item_id = any(p_issue_ids))
                     or (a.item_kind = 'store' and a.item_id = any(p_store_ids))))) then
        raise exception 'Esta solicitação de adiamento já foi utilizada com outros itens. Atualize o relatório.';
      end if;
      return (
        select jsonb_build_object(
          'batch_id', p_request_id,
          'postponed', count(*),
          'linked', count(*) filter (where previous_shipment_id is not null
                                      and previous_shipment_status in ('pending','released')),
          'items', coalesce(jsonb_agg(jsonb_build_object(
            'kind', item_kind, 'id', item_id, 'customer_id', customer_id,
            'from_day', from_day, 'to_day', to_day,
            'previous_shipment_code', previous_shipment_code) order by id), '[]'::jsonb))
          from public.report_shipment_postponements
         where batch_id = p_request_id);
    end if;
  end if;

  if (select count(*) from public.lots where id = any(p_lot_ids)) <> cardinality(p_lot_ids)
     or (select count(*) from public.logistics_pending where id = any(p_issue_ids)) <> cardinality(p_issue_ids)
     or (select count(*) from public.store_orders where id = any(p_store_ids)) <> cardinality(p_store_ids) then
    raise exception 'Um item selecionado não foi encontrado. Atualize o relatório.';
  end if;

  -- Mesma trava por cliente usada na emissão/vínculo de etiquetas: adiar e
  -- emitir para o mesmo cliente nunca correm ao mesmo tempo.
  for v_customer in
    select customer_id from public.lots where id = any(p_lot_ids)
    union select customer_id from public.logistics_pending where id = any(p_issue_ids)
    union select customer_id from public.store_orders where id = any(p_store_ids)
    order by 1
  loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_customer::text, 0));
  end loop;

  perform 1 from public.lots where id = any(p_lot_ids) order by id for update;
  perform 1 from public.logistics_pending where id = any(p_issue_ids) order by id for update;
  perform 1 from public.store_orders where id = any(p_store_ids) order by id for update;

  -- Lotes
  for rec in select * from public.lots where id = any(p_lot_ids) order by id loop
    if rec.status not in ('paid', 'pending_payment') or rec.shipped_at is not null then
      raise exception 'O lote % não pode ser adiado neste estado. Nenhum item foi alterado.', rec.code;
    end if;
    select count(*) into v_active_shipments
      from public.shipment_lots sl
      join public.shipments s on s.id = sl.shipment_id
     where sl.lot_id = rec.id and s.status <> 'cancelled';
    if v_active_shipments > 1 then
      raise exception 'O lote % está vinculado a mais de um envio ativo. Confira antes de adiar. Nenhum item foi alterado.', rec.code;
    end if;
    v_ship_id := null; v_ship_code := null; v_ship_status := null;
    v_ship_batch := null; v_ship_customer := null;
    select s.id, s.code, s.status::text, s.batch_date, s.customer_id
      into v_ship_id, v_ship_code, v_ship_status, v_ship_batch, v_ship_customer
      from public.shipment_lots sl
      join public.shipments s on s.id = sl.shipment_id
     where sl.lot_id = rec.id and s.status <> 'cancelled'
     order by s.created_at
     limit 1
     for update of s;
    if v_ship_id is not null then
      if v_ship_customer <> rec.customer_id then
        raise exception 'O lote % está vinculado a um envio de outro cliente. Confira antes de adiar. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('posted', 'delivered') then
        raise exception 'O lote % já foi postado e não pode ser adiado. Nenhum item foi alterado.', rec.code;
      end if;
      v_linked := v_linked + 1;
      v_affected_shipments := array_append(v_affected_shipments, v_ship_id);
      delete from public.shipment_lots where lot_id = rec.id and shipment_id = v_ship_id;
    end if;
    v_from := coalesce(v_ship_batch, rec.shipping_date, public.next_shipping_date(rec.auction_date));
    v_to := greatest(public.next_shipping_date(v_from), public.next_shipping_date(v_today));
    update public.lots set shipping_date = v_to, moved_at = null where id = rec.id;
    insert into public.report_shipment_postponements
      (batch_id, item_kind, item_id, customer_id, from_day, to_day,
       previous_shipment_id, previous_shipment_code, previous_shipment_status,
       reason, responsible_name, created_by)
    values (v_batch, 'lot', rec.id, rec.customer_id, v_from, v_to,
       v_ship_id, v_ship_code, v_ship_status, v_reason, v_responsible, auth.uid());
    v_items := v_items || jsonb_build_object(
      'kind', 'lot', 'id', rec.id, 'customer_id', rec.customer_id,
      'from_day', v_from, 'to_day', v_to, 'previous_shipment_code', v_ship_code);
  end loop;

  -- Prêmios de rifa, pacotinhos e reposições
  for rec in select * from public.logistics_pending where id = any(p_issue_ids) order by id loop
    if rec.cancelled_at is not null or rec.source_kind not in ('raffle', 'envelope', 'replacement') then
      raise exception 'O item % não pode ser adiado neste estado. Nenhum item foi alterado.', rec.code;
    end if;
    v_ship_id := null; v_ship_code := null; v_ship_status := null;
    v_ship_batch := null; v_ship_customer := null;
    if rec.shipment_id is not null then
      select id, code, status::text, batch_date, customer_id
        into v_ship_id, v_ship_code, v_ship_status, v_ship_batch, v_ship_customer
        from public.shipments where id = rec.shipment_id for update;
      if v_ship_id is null or v_ship_customer <> rec.customer_id then
        raise exception 'O item % está vinculado a um envio inválido. Confira antes de adiar. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('posted', 'delivered') then
        raise exception 'O item % já foi postado e não pode ser adiado. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('pending', 'released') then
        v_linked := v_linked + 1;
        v_affected_shipments := array_append(v_affected_shipments, v_ship_id);
      end if;
    end if;
    v_from := coalesce(
      case when v_ship_status in ('pending', 'released') then v_ship_batch end,
      rec.shipping_date);
    v_to := greatest(public.next_shipping_date(v_from), public.next_shipping_date(v_today));
    update public.logistics_pending
       set shipment_id = null, shipping_date = v_to, moved_at = null, moved_by = null
     where id = rec.id;
    insert into public.report_shipment_postponements
      (batch_id, item_kind, item_id, customer_id, from_day, to_day,
       previous_shipment_id, previous_shipment_code, previous_shipment_status,
       reason, responsible_name, created_by)
    values (v_batch, rec.source_kind, rec.id, rec.customer_id, v_from, v_to,
       v_ship_id, v_ship_code, v_ship_status, v_reason, v_responsible, auth.uid());
    v_items := v_items || jsonb_build_object(
      'kind', rec.source_kind, 'id', rec.id, 'customer_id', rec.customer_id,
      'from_day', v_from, 'to_day', v_to, 'previous_shipment_code', v_ship_code);
  end loop;

  -- Pedidos físicos da loja
  for rec in select * from public.store_orders where id = any(p_store_ids) order by id loop
    if rec.payment_status <> 'paid' or rec.fulfillment_status = 'fulfilled'
       or not exists (select 1 from public.store_order_items i
                       where i.order_id = rec.id and i.delivery_kind = 'physical') then
      raise exception 'O pedido % não pode ser adiado neste estado. Nenhum item foi alterado.', rec.code;
    end if;
    v_ship_id := null; v_ship_code := null; v_ship_status := null;
    v_ship_batch := null; v_ship_customer := null;
    if rec.shipment_id is not null then
      select id, code, status::text, batch_date, customer_id
        into v_ship_id, v_ship_code, v_ship_status, v_ship_batch, v_ship_customer
        from public.shipments where id = rec.shipment_id for update;
      if v_ship_id is null or v_ship_customer <> rec.customer_id then
        raise exception 'O pedido % está vinculado a um envio inválido. Confira antes de adiar. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('posted', 'delivered') then
        raise exception 'O pedido % já foi postado e não pode ser adiado. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('pending', 'released') then
        v_linked := v_linked + 1;
        v_affected_shipments := array_append(v_affected_shipments, v_ship_id);
      end if;
    end if;
    v_from := coalesce(
      case when v_ship_status in ('pending', 'released') then v_ship_batch end,
      rec.shipping_date,
      public.shipping_date_for_received_date((rec.created_at at time zone 'America/Sao_Paulo')::date));
    v_to := greatest(public.next_shipping_date(v_from), public.next_shipping_date(v_today));
    update public.store_orders
       set shipment_id = null, shipping_date = v_to, boxed_at = null,
           fulfillment_status = 'awaiting', handled_by = null, updated_at = now()
     where id = rec.id;
    insert into public.report_shipment_postponements
      (batch_id, item_kind, item_id, customer_id, from_day, to_day,
       previous_shipment_id, previous_shipment_code, previous_shipment_status,
       reason, responsible_name, created_by)
    values (v_batch, 'store', rec.id, rec.customer_id, v_from, v_to,
       v_ship_id, v_ship_code, v_ship_status, v_reason, v_responsible, auth.uid());
    v_items := v_items || jsonb_build_object(
      'kind', 'store', 'id', rec.id, 'customer_id', rec.customer_id,
      'from_day', v_from, 'to_day', v_to, 'previous_shipment_code', v_ship_code);
  end loop;

  -- O snapshot de conteúdo da etiqueta acompanha o desvinculo: o item adiado
  -- deixa de constar do pacote atual. A etiqueta em si não é cancelada, mesmo
  -- se o pacote ficar vazio; o valor declarado original é preservado.
  if cardinality(v_affected_shipments) > 0 then
    update public.shipments s
       set content_snapshot =
         (s.content_snapshot - 'lots' - 'logistics' - 'store')
         || jsonb_build_object(
           'lots', coalesce((select jsonb_agg(x order by x->>'id')
                               from jsonb_array_elements(coalesce(s.content_snapshot->'lots', '[]'::jsonb)) x
                              where not ((x->>'id')::uuid = any(p_lot_ids))), '[]'::jsonb),
           'logistics', coalesce((select jsonb_agg(x order by x->>'id')
                                    from jsonb_array_elements(coalesce(s.content_snapshot->'logistics', '[]'::jsonb)) x
                                   where not ((x->>'id')::uuid = any(p_issue_ids))), '[]'::jsonb),
           'store', coalesce((select jsonb_agg(x order by x->>'id')
                                from jsonb_array_elements(coalesce(s.content_snapshot->'store', '[]'::jsonb)) x
                               where not ((x->>'id')::uuid = any(p_store_ids))), '[]'::jsonb))
     where s.id = any(v_affected_shipments)
       and s.status in ('pending', 'released')
       and s.content_snapshot is not null;
  end if;

  return jsonb_build_object(
    'batch_id', v_batch, 'postponed', v_total, 'linked', v_linked, 'items', v_items);
end;
$$;
revoke all on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text, uuid)
  from public, anon;
grant execute on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text, uuid)
  to authenticated;

-- Compatibilidade: a assinatura antiga delega para a nova sem chave.
create or replace function public.postpone_report_items(
  p_lot_ids uuid[],
  p_issue_ids uuid[],
  p_store_ids uuid[],
  p_reason text,
  p_responsible text
) returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.postpone_report_items(p_lot_ids, p_issue_ids, p_store_ids, p_reason, p_responsible, null::uuid);
$$;
revoke all on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text)
  from public, anon;
grant execute on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text)
  to authenticated;

-- Movimentação: mesmo UUID em lotes e pendências é duplicado, não dois itens.
create or replace function public.move_report_items_to_boxes(p_lot_ids uuid[],p_issue_ids uuid[])
returns jsonb language plpgsql security definer set search_path='' as $$
declare customer uuid; issue record; blocked record; moved_lots integer:=0; moved_issues integer:=0;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 if p_lot_ids is null or p_issue_ids is null or cardinality(p_lot_ids)+cardinality(p_issue_ids) not between 1 and 100
  or array_position(p_lot_ids,null) is not null or array_position(p_issue_ids,null) is not null
  or cardinality(p_lot_ids)<>(select count(distinct x) from unnest(p_lot_ids) x)
  or cardinality(p_issue_ids)<>(select count(distinct x) from unnest(p_issue_ids) x)
  or cardinality(p_lot_ids)+cardinality(p_issue_ids)<>(select count(distinct x) from unnest(p_lot_ids||p_issue_ids) x) then raise exception 'Selecione de 1 a 100 itens diferentes.';end if;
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

-- Pacotinho vinculado segue a mesma regra de rifa/reposição: etiqueta
-- cancelada ou de outro cliente bloqueia registrar a separação.
create or replace function public.handle_envelope_logistics(p_id uuid,p_action text,p_day date default null) returns void
language plpgsql security definer set search_path='' as $$
declare p public.logistics_pending%rowtype;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 select * into p from public.logistics_pending where id=p_id and source_kind='envelope' for update;
 if not found or p.cancelled_at is not null then raise exception 'Figurinha indisponível.'; end if;
 if not exists(select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where u.logistics_id=p.id and o.status='paid') then raise exception 'Confira o pagamento desta figurinha antes de separar.'; end if;
 if p.shipment_id is not null then
   if p_action<>'box' then raise exception 'Cancele a etiqueta antes de alterar o item.'; end if;
   if not exists(select 1 from public.shipments s where s.id=p.shipment_id and s.customer_id=p.customer_id and s.status in ('pending','released','posted','delivered')) then
     raise exception 'Confira a situação da etiqueta antes de registrar a separação.';
   end if;
 end if;
 if p_action='box' then update public.logistics_pending set moved_at=coalesce(moved_at,now()),moved_by=coalesce(moved_by,auth.uid()) where id=p.id;
 elsif p_action='reopen' then update public.logistics_pending set moved_at=null,moved_by=null where id=p.id;
 elsif p_action='reschedule' and p_day is not null and extract(dow from p_day)=2 then update public.logistics_pending set shipping_date=p_day where id=p.id;
 else raise exception 'Ação inválida.'; end if;
end; $$;
revoke all on function public.handle_envelope_logistics(uuid,text,date) from public,anon;
grant execute on function public.handle_envelope_logistics(uuid,text,date) to authenticated;
