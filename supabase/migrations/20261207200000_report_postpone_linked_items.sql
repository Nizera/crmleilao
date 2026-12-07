-- Relatório de separação: adiar itens selecionados (lotes, prêmios de rifa,
-- pacotinhos, reposições e pedidos físicos da loja), inclusive já vinculados
-- a uma etiqueta pendente/aguardando postagem. O item é desvinculado do envio
-- atual e passa para o próximo envio; a etiqueta não é cancelada.
begin;

-- Pedidos da loja não tinham data própria de envio (era derivada da criação
-- ou da etiqueta). A data explícita guarda o adiamento e impede que o pedido
-- volte para uma etiqueta anterior ao próximo envio.
alter table public.store_orders add column if not exists shipping_date date;
create index if not exists store_orders_shipping_date_idx
  on public.store_orders (shipping_date)
  where shipping_date is not null and shipment_id is null;

-- Pedido novo já nasce com a data de envio da regra de recebimento: comprado
-- na véspera do envio (segunda) entra só no envio seguinte (15/12 neste ciclo).
create or replace function public.store_orders_fill_shipping_date()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.shipping_date is null then
    new.shipping_date := public.shipping_date_for_received_date(
      (coalesce(new.created_at, now()) at time zone 'America/Sao_Paulo')::date);
  end if;
  return new;
end;
$$;
revoke all on function public.store_orders_fill_shipping_date() from public, anon, authenticated;
drop trigger if exists store_orders_fill_shipping_date on public.store_orders;
create trigger store_orders_fill_shipping_date
  before insert on public.store_orders
  for each row execute function public.store_orders_fill_shipping_date();

-- Auditoria do adiamento pelo relatório: um registro por item, agrupados por
-- batch_id, com motivo, responsável informado e envio anterior.
create table if not exists public.report_shipment_postponements (
  id bigint generated always as identity primary key,
  batch_id uuid not null,
  item_kind text not null check (item_kind in ('lot', 'raffle', 'envelope', 'replacement', 'store')),
  item_id uuid not null,
  customer_id uuid not null references public.customers (id),
  from_day date not null,
  to_day date not null,
  previous_shipment_id uuid references public.shipments (id),
  previous_shipment_code text,
  previous_shipment_status text,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  responsible_name text not null check (length(btrim(responsible_name)) between 2 and 120),
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists report_shipment_postponements_batch_idx
  on public.report_shipment_postponements (batch_id, id);
create index if not exists report_shipment_postponements_item_idx
  on public.report_shipment_postponements (item_kind, item_id, created_at desc);
alter table public.report_shipment_postponements enable row level security;
revoke all on public.report_shipment_postponements from public, anon, authenticated;

create or replace function public.postpone_report_items(
  p_lot_ids uuid[],
  p_issue_ids uuid[],
  p_store_ids uuid[],
  p_reason text,
  p_responsible text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch uuid := gen_random_uuid();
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
     or cardinality(p_store_ids) <> (select count(distinct x) from unnest(p_store_ids) x) then
    raise exception 'Selecione de 1 a 100 itens diferentes para adiar.';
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
           fulfillment_status = 'awaiting', handled_by = auth.uid(), updated_at = now()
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
revoke all on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text)
  from public, anon;
grant execute on function public.postpone_report_items(uuid[], uuid[], uuid[], text, text)
  to authenticated;

-- Pedido da loja adiado (shipping_date futura) não entra em etiqueta anterior
-- ao próximo envio. Sem data explícita, o comportamento atual é preservado.
CREATE OR REPLACE FUNCTION public.bind_store_orders_to_shipment_base(p_shipment uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 s public.shipments%rowtype;
 n integer;
begin
 select * into s
 from public.shipments
 where id=p_shipment
 for update;

 if not found or s.status<>'pending' then
  raise exception 'Envio indisponível.';
 end if;

 perform pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended(s.customer_id::text,0)
 );

 perform public.assert_customer_shipping_ready_for_date(
  s.customer_id,s.batch_date
 );

 perform public.assert_store_shipping_ready(
  s.customer_id,s.batch_date
 );

 perform o.id
 from public.store_orders o
 where o.customer_id=s.customer_id
 and o.payment_status='paid'
 and o.fulfillment_status<>'fulfilled'
 and o.shipment_id is null
 and (o.shipping_date is null or o.shipping_date<=s.batch_date)
 and o.created_at<(
  (s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'
 )
 order by o.id
 for update;

 if exists(
  select 1 from public.store_orders o
  where o.customer_id=s.customer_id
  and o.payment_status='paid'
  and o.fulfillment_status<>'fulfilled'
  and o.shipment_id is null
  and (o.shipping_date is null or o.shipping_date<=s.batch_date)
  and o.created_at<(
   (s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'
  )
  and public.store_shipment_declared_value(o.id,o.shipping_declared_value) is null
  and exists(
   select 1 from public.store_order_items i
   where i.order_id=o.id and i.delivery_kind='physical'
  )
 ) then
  raise exception 'Confira o valor declarado dos pedidos da loja.';
 end if;

 update public.store_orders o
 set shipment_id=s.id, shipping_declared_value=public.store_shipment_declared_value(o.id,o.shipping_declared_value), updated_at=now()
 where o.customer_id=s.customer_id
 and o.payment_status='paid'
 and o.fulfillment_status<>'fulfilled'
 and o.shipment_id is null
 and (o.shipping_date is null or o.shipping_date<=s.batch_date)
 and o.created_at<(
  (s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'
 )
 and exists(
  select 1 from public.store_order_items i
  where i.order_id=o.id and i.delivery_kind='physical'
 );

 get diagnostics n=row_count;

 if n=0
 and not exists(
  select 1 from public.shipment_lots sl
  join public.lots l on l.id=sl.lot_id
  where sl.shipment_id=s.id
  and l.customer_id=s.customer_id
  and l.status='paid'
 )
 and not public.raffle_only_package(
  s.customer_id,s.batch_date,s.id
 )
 and not public.is_company_prize_package(s.id)
 and not exists(select 1 from public.logistics_pending p join public.envelope_units u on u.logistics_id=p.id join public.envelope_orders o on o.id=u.order_id where p.customer_id=s.customer_id and p.shipping_date<=s.batch_date and p.cancelled_at is null and (p.shipment_id is null or p.shipment_id=s.id) and o.status='paid') then
  raise exception 'Nenhum lote, produto ou prêmio elegível disponível para envio.';
 end if;

 return n;
end;
$function$;

CREATE OR REPLACE FUNCTION public.bind_shipment_contents(p_shipment uuid, p_expected jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.shipments%rowtype; actual jsonb; canonical jsonb; declared numeric; n integer; override_value numeric;
begin
 select * into s from public.shipments where id=p_shipment for update;
 if not found or s.status<>'pending' then raise exception 'Envio indisponível.'; end if;
 if jsonb_typeof(p_expected->'store') is distinct from 'array' or jsonb_typeof(p_expected->'logistics') is distinct from 'array' or jsonb_typeof(p_expected->'lots') is distinct from 'array' then raise exception 'Conteúdo do pacote inválido.'; end if;
 if jsonb_array_length(p_expected->'store')>500 or jsonb_array_length(p_expected->'logistics')>500 or jsonb_array_length(p_expected->'lots')>500 then raise exception 'Limite de itens do pacote excedido.'; end if;
 select jsonb_build_object('store',coalesce((select jsonb_agg(x order by x->>'id') from jsonb_array_elements(p_expected->'store') x),'[]'::jsonb),
 'logistics',coalesce((select jsonb_agg(x order by x->>'id') from jsonb_array_elements(p_expected->'logistics') x),'[]'::jsonb),
 'lots',coalesce((select jsonb_agg(x order by x->>'id') from jsonb_array_elements(p_expected->'lots') x),'[]'::jsonb)) into canonical;
 if p_expected ? 'declared_value' then
  override_value:=(p_expected->>'declared_value')::numeric;
  if override_value is null or override_value<=0 or override_value>100000 or override_value<>round(override_value,2) then raise exception 'Valor declarado inválido.';end if;
  canonical:=canonical||jsonb_build_object('declared_value',override_value);
 end if;
 if s.content_snapshot is not null then
  if s.content_snapshot<>canonical then raise exception 'O conteúdo desta etiqueta já foi definido.'; end if;
  return 0;
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.customer_id::text,0));
 -- Trava também pedidos ainda não pagos: eles não podem virar outro item
 -- elegível/na caixa entre a comparação e o vínculo.
 perform id from public.store_orders where customer_id=s.customer_id and created_at<((s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo') order by id for update;
 perform id from public.logistics_pending where customer_id=s.customer_id and shipping_date<=s.batch_date order by id for update;
 perform l.id from public.lots l join public.shipment_lots sl on sl.lot_id=l.id where sl.shipment_id=s.id order by l.id for update of l;
 select jsonb_build_object(
 'store',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'value',public.store_shipment_declared_value(o.id,o.shipping_declared_value)) order by o.id) from public.store_orders o where o.customer_id=s.customer_id and o.payment_status='paid' and o.fulfillment_status<>'fulfilled' and o.shipment_id is null and (o.shipping_date is null or o.shipping_date<=s.batch_date) and o.created_at<((s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo') and exists(select 1 from public.store_order_items i where i.order_id=o.id and i.delivery_kind='physical')),'[]'::jsonb),
 'logistics',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'value',p.shipping_declared_value) order by p.id) from public.logistics_pending p where p.customer_id=s.customer_id and p.shipping_date<=s.batch_date and p.shipment_id is null and p.cancelled_at is null),'[]'::jsonb),
 'lots',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'value',l.arremate_value) order by l.id) from public.shipment_lots sl join public.lots l on l.id=sl.lot_id where sl.shipment_id=s.id and l.customer_id=s.customer_id and l.status='paid'),'[]'::jsonb)) into actual;
 if override_value is not null then actual:=actual||jsonb_build_object('declared_value',override_value);end if;
 if actual<>canonical then raise exception 'O conteúdo do pacote mudou durante a emissão. Atualize a separação e emita novamente.'; end if;
 select coalesce(sum((x->>'value')::numeric),0) into declared from jsonb_array_elements((actual->'store')||(actual->'logistics')||(actual->'lots')) x;
 if override_value is not null then declared:=override_value;end if;
 if s.insurance_value>0 and round(s.insurance_value,2)<>round(declared,2) then raise exception 'O seguro não corresponde ao conteúdo declarado.'; end if;
 n:=public.bind_store_orders_to_shipment(s.id);
 perform public.assert_shipment_raffle_payments(s.id);
 -- Defesa adicional contra qualquer camada de vínculo que acrescente itens.
 select jsonb_build_object(
 'store',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'value',o.shipping_declared_value) order by o.id) from public.store_orders o where o.shipment_id=s.id),'[]'::jsonb),
 'logistics',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'value',p.shipping_declared_value) order by p.id) from public.logistics_pending p where p.shipment_id=s.id),'[]'::jsonb),
 'lots',actual->'lots') into actual;
 if override_value is not null then actual:=actual||jsonb_build_object('declared_value',override_value);end if;
 if actual<>canonical then raise exception 'O conteúdo vinculado diverge da declaração. Emita novamente.'; end if;
 update public.shipments set content_snapshot=canonical where id=s.id;
 return n;
end; $function$
;

CREATE OR REPLACE FUNCTION public.validate_shipment_draft_before_envelopes(p_customer uuid, p_day date, p_expected jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actual jsonb;
 canonical jsonb;
begin
 if p_customer is null or p_day is null then
  raise exception 'Informe cliente e data do envio.';
 end if;

 if jsonb_typeof(p_expected->'lots') is distinct from 'array'
 or jsonb_typeof(p_expected->'store') is distinct from 'array'
 or jsonb_typeof(p_expected->'logistics') is distinct from 'array' then
  raise exception 'Conteúdo do pacote inválido.';
 end if;

 if jsonb_array_length(p_expected->'lots')>500
 or jsonb_array_length(p_expected->'store')>500
 or jsonb_array_length(p_expected->'logistics')>500 then
  raise exception 'Limite de itens excedido.';
 end if;

 perform public.assert_customer_shipping_ready_for_date(
  p_customer,p_day
 );

 perform public.assert_store_shipping_ready(p_customer,p_day);

 select jsonb_build_object(
  'lots',
  coalesce((
   select jsonb_agg(
    jsonb_build_object('id',l.id,'value',l.arremate_value)
    order by l.id
   )
   from public.lots l
   where l.customer_id=p_customer
   and l.status='paid'
   and l.id in(
    select (x->>'id')::uuid
    from jsonb_array_elements(p_expected->'lots') x
   )
   and not exists(
    select 1 from public.shipment_lots sl
    join public.shipments s on s.id=sl.shipment_id
    where sl.lot_id=l.id and s.status<>'cancelled'
   )
  ),'[]'::jsonb),

  'store',
  coalesce((
   select jsonb_agg(
    jsonb_build_object('id',o.id,'value',public.store_shipment_declared_value(o.id,o.shipping_declared_value))
    order by o.id
   )
   from public.store_orders o
   where o.customer_id=p_customer
   and o.payment_status='paid'
   and o.fulfillment_status<>'fulfilled'
   and o.shipment_id is null
   and (o.shipping_date is null or o.shipping_date<=p_day)
   and o.created_at<(
    (p_day+1)::timestamp at time zone 'America/Sao_Paulo'
   )
   and exists(
    select 1 from public.store_order_items i
    where i.order_id=o.id and i.delivery_kind='physical'
   )
  ),'[]'::jsonb),

  'logistics',
  coalesce((
   select jsonb_agg(
    jsonb_build_object('id',p.id,'value',p.shipping_declared_value)
    order by p.id
   )
   from public.logistics_pending p
   where p.customer_id=p_customer
   and p.shipping_date<=p_day
   and p.shipment_id is null
   and p.cancelled_at is null
  ),'[]'::jsonb)
 ) into actual;

 select jsonb_build_object(
  'lots',
  coalesce((
   select jsonb_agg(x order by x->>'id')
   from jsonb_array_elements(p_expected->'lots') x
  ),'[]'::jsonb),
  'store',
  coalesce((
   select jsonb_agg(x order by x->>'id')
   from jsonb_array_elements(p_expected->'store') x
  ),'[]'::jsonb),
  'logistics',
  coalesce((
   select jsonb_agg(x order by x->>'id')
   from jsonb_array_elements(p_expected->'logistics') x
  ),'[]'::jsonb)
 ) into canonical;

 if actual<>canonical then
  raise exception 'O conteúdo do pacote mudou. Atualize a tela antes de emitir.';
 end if;

 if exists(
  select 1
  from public.logistics_pending p
  left join public.raffle_awards a on a.logistics_id=p.id
  left join public.raffle_orders o on o.id=a.order_id
  where p.customer_id=p_customer
  and p.shipping_date<=p_day
  and p.shipment_id is null
  and p.cancelled_at is null
  and p.source_kind='raffle'
  and o.status is distinct from 'paid'
 ) then
  raise exception 'Há prêmio com pagamento em análise. Confira antes de emitir.';
 end if;
end;
$function$
;

create or replace function public.is_company_envelope_package(p_shipment uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.shipments s where s.id=p_shipment
 and exists(select 1 from public.logistics_pending p where p.customer_id=s.customer_id and p.source_kind='envelope' and p.cancelled_at is null and p.shipping_date<=s.batch_date
 and (p.shipment_id=s.id or (s.content_snapshot is null and p.shipment_id is null)))
 and not exists(select 1 from public.shipment_lots sl join public.lots l on l.id=sl.lot_id where sl.shipment_id=s.id
 and (l.customer_id<>s.customer_id or l.arremate_value<>0 or l.voucher_amount>0 or l.status not in('paid','shipped','delivered')))
 and (exists(select 1 from public.shipment_lots where shipment_id=s.id)
 or exists(select 1 from public.logistics_pending p join public.raffle_awards a on a.logistics_id=p.id join public.raffle_orders o on o.id=a.order_id
 where p.customer_id=s.customer_id and p.source_kind='raffle' and p.cancelled_at is null and p.shipping_date<=s.batch_date and o.status='paid'
 and (p.shipment_id=s.id or (s.content_snapshot is null and p.shipment_id is null))))
 and not exists(select 1 from public.store_orders o where o.customer_id=s.customer_id and o.payment_status='paid' and o.fulfillment_status<>'fulfilled'
 and exists(select 1 from public.store_order_items i where i.order_id=o.id and i.delivery_kind='physical')
 and (o.shipment_id=s.id or (s.content_snapshot is null and o.shipment_id is null and (o.shipping_date is null or o.shipping_date<=s.batch_date) and o.created_at<((s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo')))));
$$;

revoke all on function public.bind_store_orders_to_shipment_base(uuid) from public, anon, authenticated, service_role;
revoke all on function public.bind_shipment_contents(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.bind_shipment_contents(uuid, jsonb) to service_role;
revoke all on function public.validate_shipment_draft_before_envelopes(uuid, date, jsonb) from public, anon, authenticated;
grant execute on function public.validate_shipment_draft_before_envelopes(uuid, date, jsonb) to service_role;
revoke all on function public.is_company_envelope_package(uuid) from public, anon, authenticated;
grant execute on function public.is_company_envelope_package(uuid) to service_role;

commit;
