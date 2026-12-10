-- Reteste do Alterar envio contra os erros históricos do botão adiar.
-- Correções: data efetiva conferida nos dois sentidos (inclusive sem
-- p_target_date e adiar para o passado), from_day = data real de origem
-- (auditoria e frete), snapshot malformado não trava a operação, frete
-- reserved acompanha, pedido de pacotinho de outro dono recusado e
-- contagem de itens restantes só com item físico pagável.

alter table public.report_shipment_postponements
  add column if not exists direction text not null default 'postpone';
alter table public.report_shipment_postponements
  drop constraint if exists report_shipment_postponements_direction_check;
alter table public.report_shipment_postponements
  add constraint report_shipment_postponements_direction_check
  check (direction in ('postpone', 'anticipate'));

create or replace function public.change_report_items_shipping(
  p_lot_ids uuid[],
  p_issue_ids uuid[],
  p_store_ids uuid[],
  p_reason text,
  p_responsible text,
  p_request_id uuid default null,
  p_direction text default 'postpone',
  p_target_date date default null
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
  v_direction text := coalesce(nullif(btrim(coalesce(p_direction, '')), ''), 'postpone');
  v_verb text;
  v_weekday integer;
  v_current date;
  v_pair record;
  v_remaining integer;
  v_dest_status text;
  v_origin_status text;
begin
  if public.has_staff_write() is not true then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if v_direction not in ('postpone', 'anticipate') then
    raise exception 'Escolha adiar ou antecipar o envio.';
  end if;
  v_verb := case when v_direction = 'anticipate' then 'antecipar' else 'adiar' end;
  select coalesce((select shipping_weekday from public.app_settings where id = true), 2)::integer
    into v_weekday;
  if p_target_date is not null
     and extract(dow from p_target_date)::integer <> v_weekday then
    raise exception 'Escolha uma data de envio válida (dia de envio configurado).';
  end if;
  if p_target_date is not null and p_target_date < v_today then
    if v_direction = 'postpone' then
      raise exception 'Adiar exige uma data de envio futura. Nenhum item foi alterado.';
    end if;
    if p_target_date < v_today - 7 then
      raise exception 'Esse envio já foi encerrado e não pode receber itens antecipados. Nenhum item foi alterado.';
    end if;
    if not exists (select 1 from public.shipments
                    where batch_date = p_target_date
                      and status in ('pending', 'released')) then
      raise exception 'Esse envio já foi postado/encerrado e não pode receber itens antecipados. Nenhum item foi alterado.';
    end if;
  end if;
  if length(v_reason) not between 3 and 500 then
    raise exception 'Informe o motivo da alteração de envio.';
  end if;
  if length(v_responsible) not between 2 and 120 then
    raise exception 'Informe o nome do responsável pela alteração de envio.';
  end if;
  if p_lot_ids is null or p_issue_ids is null or p_store_ids is null then
    raise exception 'Selecione de 1 a 100 itens diferentes para alterar o envio.';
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
    raise exception 'Selecione de 1 a 100 itens diferentes para alterar o envio.';
  end if;
  -- Idempotência: repetir a mesma solicitação (duplo clique, retry após
  -- resposta perdida) retorna o resultado já gravado, sem adiar de novo.
  if p_request_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('change-shipping:' || p_request_id::text, 0));
    if exists (select 1 from public.report_shipment_postponements where batch_id = p_request_id) then
      if (select count(*) from public.report_shipment_postponements where batch_id = p_request_id) <> v_total
         or exists (
           select 1 from public.report_shipment_postponements a
            where a.batch_id = p_request_id
              and (a.created_by is distinct from auth.uid()
                   or a.reason <> v_reason
                   or a.responsible_name <> v_responsible
                   or a.direction <> v_direction
                   or (p_target_date is not null and a.to_day <> p_target_date)
                   or not (
                     (a.item_kind = 'lot' and a.item_id = any(p_lot_ids))
                     or (a.item_kind in ('raffle','envelope','replacement') and a.item_id = any(p_issue_ids))
                     or (a.item_kind = 'store' and a.item_id = any(p_store_ids))))) then
        raise exception 'Esta solicitação de alteração de envio já foi utilizada com outros itens. Atualize o relatório.';
      end if;
      return (
        select jsonb_build_object(
          'batch_id', p_request_id,
          'postponed', count(*), 'changed', count(*), 'direction', v_direction,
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
      raise exception 'O lote % não pode ter o envio alterado neste estado. Nenhum item foi alterado.', rec.code;
    end if;
    select count(*) into v_active_shipments
      from public.shipment_lots sl
      join public.shipments s on s.id = sl.shipment_id
     where sl.lot_id = rec.id and s.status <> 'cancelled';
    if v_active_shipments > 1 then
      raise exception 'O lote % está vinculado a mais de um envio ativo. Confira antes de alterar o envio. Nenhum item foi alterado.', rec.code;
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
        raise exception 'O lote % está vinculado a um envio de outro cliente. Confira antes de alterar o envio. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('posted', 'delivered') then
        raise exception 'O lote % já foi postado e não pode ter o envio alterado. Nenhum item foi alterado.', rec.code;
      end if;
      v_linked := v_linked + 1;
      v_affected_shipments := array_append(v_affected_shipments, v_ship_id);
      delete from public.shipment_lots where lot_id = rec.id and shipment_id = v_ship_id;
    end if;
    v_from := greatest(v_ship_batch, rec.shipping_date, public.shipping_date_for_received_date(rec.auction_date));
    v_current := coalesce(case when v_ship_status in ('pending', 'released') then v_ship_batch end,
                          rec.shipping_date, v_from);
    v_to := case
      when p_target_date is not null then p_target_date
      when v_direction = 'anticipate' then v_current - 7
      else greatest(public.next_shipping_date(v_from), public.next_shipping_date(v_today)) end;
    if (v_direction = 'postpone' and v_to <= v_current)
       or (v_direction = 'anticipate' and v_to >= v_current) then
      raise exception 'A data escolhida não % o lote %. Nenhum item foi alterado.',
        case when v_direction = 'anticipate' then 'antecipa' else 'adia' end, rec.code;
    end if;
    if v_to < v_today - 7
       or (v_to < v_today and not exists (select 1 from public.shipments
             where batch_date = v_to and status in ('pending', 'released'))) then
      raise exception 'Esse envio já foi postado/encerrado e não pode receber o lote %. Nenhum item foi alterado.', rec.code;
    end if;
    v_from := v_current;
    update public.lots set shipping_date = v_to, moved_at = null where id = rec.id;
    insert into public.report_shipment_postponements
      (batch_id, item_kind, item_id, customer_id, from_day, to_day,
       previous_shipment_id, previous_shipment_code, previous_shipment_status,
       reason, responsible_name, created_by, direction)
    values (v_batch, 'lot', rec.id, rec.customer_id, v_from, v_to,
       v_ship_id, v_ship_code, v_ship_status, v_reason, v_responsible, auth.uid(), v_direction);
    v_items := v_items || jsonb_build_object(
      'kind', 'lot', 'id', rec.id, 'customer_id', rec.customer_id,
      'from_day', v_from, 'to_day', v_to, 'previous_shipment_code', v_ship_code);
  end loop;

  -- Prêmios de rifa, pacotinhos e reposições
  for rec in select * from public.logistics_pending where id = any(p_issue_ids) order by id loop
    if rec.cancelled_at is not null or rec.source_kind not in ('raffle', 'envelope', 'replacement') then
      raise exception 'O item % não pode ter o envio alterado neste estado. Nenhum item foi alterado.', rec.code;
    end if;
    if rec.source_kind = 'envelope' and exists (
      select 1 from public.envelope_units u
      join public.envelope_orders o on o.id = u.order_id
       where u.logistics_id = rec.id
         and (u.customer_id <> rec.customer_id or o.customer_id <> rec.customer_id)) then
      raise exception 'O item % está vinculado a um pedido de outro cliente. Confira antes de alterar o envio. Nenhum item foi alterado.', rec.code;
    end if;
    v_ship_id := null; v_ship_code := null; v_ship_status := null;
    v_ship_batch := null; v_ship_customer := null;
    if rec.shipment_id is not null then
      select id, code, status::text, batch_date, customer_id
        into v_ship_id, v_ship_code, v_ship_status, v_ship_batch, v_ship_customer
        from public.shipments where id = rec.shipment_id for update;
      if v_ship_id is null or v_ship_customer <> rec.customer_id then
        raise exception 'O item % está vinculado a um envio inválido. Confira antes de alterar o envio. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('posted', 'delivered') then
        raise exception 'O item % já foi postado e não pode ter o envio alterado. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('pending', 'released') then
        v_linked := v_linked + 1;
        v_affected_shipments := array_append(v_affected_shipments, v_ship_id);
      end if;
    end if;
    v_from := greatest(
      case when v_ship_status in ('pending', 'released') then v_ship_batch end,
      rec.shipping_date);
    v_current := coalesce(case when v_ship_status in ('pending', 'released') then v_ship_batch end,
                          rec.shipping_date, v_from);
    v_to := case
      when p_target_date is not null then p_target_date
      when v_direction = 'anticipate' then v_current - 7
      else greatest(public.next_shipping_date(v_from), public.next_shipping_date(v_today)) end;
    if (v_direction = 'postpone' and v_to <= v_current)
       or (v_direction = 'anticipate' and v_to >= v_current) then
      raise exception 'A data escolhida não % o item %. Nenhum item foi alterado.',
        case when v_direction = 'anticipate' then 'antecipa' else 'adia' end, rec.code;
    end if;
    if v_to < v_today - 7
       or (v_to < v_today and not exists (select 1 from public.shipments
             where batch_date = v_to and status in ('pending', 'released'))) then
      raise exception 'Esse envio já foi postado/encerrado e não pode receber o item %. Nenhum item foi alterado.', rec.code;
    end if;
    v_from := v_current;
    update public.logistics_pending
       set shipment_id = null, shipping_date = v_to, moved_at = null, moved_by = null
     where id = rec.id;
    insert into public.report_shipment_postponements
      (batch_id, item_kind, item_id, customer_id, from_day, to_day,
       previous_shipment_id, previous_shipment_code, previous_shipment_status,
       reason, responsible_name, created_by, direction)
    values (v_batch, rec.source_kind, rec.id, rec.customer_id, v_from, v_to,
       v_ship_id, v_ship_code, v_ship_status, v_reason, v_responsible, auth.uid(), v_direction);
    v_items := v_items || jsonb_build_object(
      'kind', rec.source_kind, 'id', rec.id, 'customer_id', rec.customer_id,
      'from_day', v_from, 'to_day', v_to, 'previous_shipment_code', v_ship_code);
  end loop;

  -- Pedidos físicos da loja
  for rec in select * from public.store_orders where id = any(p_store_ids) order by id loop
    if rec.payment_status <> 'paid' or rec.fulfillment_status = 'fulfilled'
       or not exists (select 1 from public.store_order_items i
                       where i.order_id = rec.id and i.delivery_kind = 'physical') then
      raise exception 'O pedido % não pode ter o envio alterado neste estado. Nenhum item foi alterado.', rec.code;
    end if;
    v_ship_id := null; v_ship_code := null; v_ship_status := null;
    v_ship_batch := null; v_ship_customer := null;
    if rec.shipment_id is not null then
      select id, code, status::text, batch_date, customer_id
        into v_ship_id, v_ship_code, v_ship_status, v_ship_batch, v_ship_customer
        from public.shipments where id = rec.shipment_id for update;
      if v_ship_id is null or v_ship_customer <> rec.customer_id then
        raise exception 'O pedido % está vinculado a um envio inválido. Confira antes de alterar o envio. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('posted', 'delivered') then
        raise exception 'O pedido % já foi postado e não pode ter o envio alterado. Nenhum item foi alterado.', rec.code;
      end if;
      if v_ship_status in ('pending', 'released') then
        v_linked := v_linked + 1;
        v_affected_shipments := array_append(v_affected_shipments, v_ship_id);
      end if;
    end if;
    v_from := greatest(
      case when v_ship_status in ('pending', 'released') then v_ship_batch end,
      rec.shipping_date,
      public.shipping_date_for_received_date((rec.created_at at time zone 'America/Sao_Paulo')::date));
    v_current := coalesce(case when v_ship_status in ('pending', 'released') then v_ship_batch end,
                          rec.shipping_date, v_from);
    v_to := case
      when p_target_date is not null then p_target_date
      when v_direction = 'anticipate' then v_current - 7
      else greatest(public.next_shipping_date(v_from), public.next_shipping_date(v_today)) end;
    if (v_direction = 'postpone' and v_to <= v_current)
       or (v_direction = 'anticipate' and v_to >= v_current) then
      raise exception 'A data escolhida não % o pedido %. Nenhum item foi alterado.',
        case when v_direction = 'anticipate' then 'antecipa' else 'adia' end, rec.code;
    end if;
    if v_to < v_today - 7
       or (v_to < v_today and not exists (select 1 from public.shipments
             where batch_date = v_to and status in ('pending', 'released'))) then
      raise exception 'Esse envio já foi postado/encerrado e não pode receber o pedido %. Nenhum item foi alterado.', rec.code;
    end if;
    v_from := v_current;
    update public.store_orders
       set shipment_id = null, shipping_date = v_to, boxed_at = null,
           fulfillment_status = 'awaiting', handled_by = null, updated_at = now()
     where id = rec.id;
    insert into public.report_shipment_postponements
      (batch_id, item_kind, item_id, customer_id, from_day, to_day,
       previous_shipment_id, previous_shipment_code, previous_shipment_status,
       reason, responsible_name, created_by, direction)
    values (v_batch, 'store', rec.id, rec.customer_id, v_from, v_to,
       v_ship_id, v_ship_code, v_ship_status, v_reason, v_responsible, auth.uid(), v_direction);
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
                               from jsonb_array_elements(case when jsonb_typeof(s.content_snapshot->'lots') = 'array' then s.content_snapshot->'lots' else '[]'::jsonb end) x
                              where not coalesce(((x->>'id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' and (x->>'id')::uuid = any(p_lot_ids)), false)), '[]'::jsonb),
           'logistics', coalesce((select jsonb_agg(x order by x->>'id')
                                    from jsonb_array_elements(case when jsonb_typeof(s.content_snapshot->'logistics') = 'array' then s.content_snapshot->'logistics' else '[]'::jsonb end) x
                                   where not coalesce(((x->>'id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' and (x->>'id')::uuid = any(p_issue_ids)), false)), '[]'::jsonb),
           'store', coalesce((select jsonb_agg(x order by x->>'id')
                                from jsonb_array_elements(case when jsonb_typeof(s.content_snapshot->'store') = 'array' then s.content_snapshot->'store' else '[]'::jsonb end) x
                               where not coalesce(((x->>'id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' and (x->>'id')::uuid = any(p_store_ids)), false)), '[]'::jsonb))
     where s.id = any(v_affected_shipments)
       and s.status in ('pending', 'released')
       and jsonb_typeof(s.content_snapshot) = 'object';
  end if;

  -- Pacotinho: o pedido acompanha a nova data quando todos os itens dele
  -- foram alterados juntos (o crédito de frete embutido vai junto).
  update public.envelope_orders o
     set shipping_date = a.to_day
    from public.envelope_units u
    join public.report_shipment_postponements a
      on a.batch_id = v_batch and a.item_kind = 'envelope' and a.item_id = u.logistics_id
   where u.order_id = o.id
     and o.customer_id = a.customer_id
     and not exists (
       select 1 from public.envelope_units u2
       join public.logistics_pending p2 on p2.id = u2.logistics_id
        where u2.order_id = o.id and p2.cancelled_at is null
          and p2.shipping_date is distinct from a.to_day);

  -- Frete unificado: se nenhum item do cliente restou na data de origem, a
  -- obrigação acompanha a alteração em vez de cobrar de novo no destino.
  -- (Prêmio de rifa já é tratado pelo trigger ensure_raffle_freight_obligation;
  -- aqui cobrimos lote, pacotinho, reposição e loja, sem duplicar.)
  for v_pair in
    select distinct customer_id, from_day, to_day
      from public.report_shipment_postponements where batch_id = v_batch
  loop
    select
      (select count(*) from public.lots
        where customer_id = v_pair.customer_id and shipping_date = v_pair.from_day
          and status = 'paid' and shipped_at is null)
      + (select count(*) from public.logistics_pending
          where customer_id = v_pair.customer_id and shipping_date = v_pair.from_day
            and cancelled_at is null)
      + (select count(*) from public.store_orders so
          where so.customer_id = v_pair.customer_id and so.shipping_date = v_pair.from_day
            and so.payment_status = 'paid' and so.fulfillment_status <> 'fulfilled'
            and exists (select 1 from public.store_order_items i
                         where i.order_id = so.id and i.delivery_kind = 'physical'))
      into v_remaining;
    if v_remaining > 0 then continue; end if;
    select status into v_dest_status from public.shipment_freight_obligations
     where customer_id = v_pair.customer_id and shipping_date = v_pair.to_day
       and status in ('due', 'reserved', 'paid', 'company');
    select status into v_origin_status from public.shipment_freight_obligations
     where customer_id = v_pair.customer_id and shipping_date = v_pair.from_day
       and status in ('due', 'reserved', 'paid', 'company');
    if v_origin_status is null then continue; end if;
    if v_dest_status is null then
      if v_origin_status in ('due', 'reserved', 'paid', 'company') then
        update public.shipment_freight_obligations
           set shipping_date = v_pair.to_day, updated_at = now()
         where customer_id = v_pair.customer_id and shipping_date = v_pair.from_day
           and status = v_origin_status;
      end if;
    elsif v_dest_status in ('due', 'reserved')
          and v_origin_status in ('paid', 'company', 'reserved') then
      update public.shipment_freight_obligations
         set status = 'cancelled', updated_at = now()
       where customer_id = v_pair.customer_id and shipping_date = v_pair.to_day
         and status = v_dest_status;
      update public.shipment_freight_obligations
         set shipping_date = v_pair.to_day, updated_at = now()
       where customer_id = v_pair.customer_id and shipping_date = v_pair.from_day
         and status = v_origin_status;
    elsif v_origin_status = 'due' then
      update public.shipment_freight_obligations
         set status = 'cancelled', updated_at = now()
       where customer_id = v_pair.customer_id and shipping_date = v_pair.from_day
         and status = 'due';
    end if;
  end loop;

  return jsonb_build_object(
    'batch_id', v_batch, 'postponed', v_total, 'changed', v_total,
    'direction', v_direction, 'linked', v_linked, 'items', v_items);
end;
$$;

revoke all on function public.change_report_items_shipping(uuid[], uuid[], uuid[], text, text, uuid, text, date)
  from public, anon;
grant execute on function public.change_report_items_shipping(uuid[], uuid[], uuid[], text, text, uuid, text, date)
  to authenticated;

-- Compatibilidade: o adiamento antigo delega para a função nova.
create or replace function public.postpone_report_items(
  p_lot_ids uuid[],
  p_issue_ids uuid[],
  p_store_ids uuid[],
  p_reason text,
  p_responsible text,
  p_request_id uuid default null
) returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.change_report_items_shipping(
    p_lot_ids, p_issue_ids, p_store_ids, p_reason, p_responsible,
    p_request_id, 'postpone', null::date);
$$;
revoke all on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text, uuid)
  from public, anon;
grant execute on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text, uuid)
  to authenticated;
