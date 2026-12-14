-- Pix de pacotinho expira em 10 minutos (14/12/2026).
-- O provedor exige validade minima de 30 minutos no QR; o prazo de 10
-- minutos e local: vencido ele, o servidor cancela a order no Mercado Pago
-- e so libera o frete reservado apos a confirmacao do cancelamento.
-- Pedidos antigos recebem 10 minutos de transicao a partir desta migration.
--
-- Credito de frete adiado: a cotacao unificada passa a transferir o credito
-- pago/empresa de data anterior diretamente para a data cotada, mesmo sem
-- obrigacao 'due' preexistente nela. Antes, sem 'due' na data nova, a
-- reconciliacao nao tinha para onde mover e o pacotinho cobrava frete novo
-- de quem ja tinha credito adiado disponivel (caso Felipe Augusto).

begin;

alter table public.envelope_orders
  add column if not exists reservation_expires_at timestamptz
    not null default (now() + interval '10 minutes'),
  add column if not exists checked_at timestamptz;

create index if not exists envelope_orders_reservation_deadline_idx
  on public.envelope_orders(reservation_expires_at, checked_at)
  where status in ('creating','pending');

create or replace function public.normalize_envelope_timeout()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.status = 'cancelled' and new.reservation_expires_at <= now() then
    new.status := 'expired';
  end if;
  return new;
end $function$;
revoke all on function public.normalize_envelope_timeout()
  from public, anon, authenticated;

drop trigger if exists envelope_normalize_timeout on public.envelope_orders;
create trigger envelope_normalize_timeout
  before update of status on public.envelope_orders
  for each row execute function public.normalize_envelope_timeout();

-- Fila de reconciliacao: vencidos primeiro, com trava anti-concorrencia.
create or replace function public.claim_envelope_reconciliation()
returns setof public.envelope_orders
language sql
security definer
set search_path to ''
as $function$
  with candidates as (
    select id from public.envelope_orders
     where status in ('creating','pending','review')
       and (checked_at is null or checked_at < now() - interval '45 seconds')
     order by (status in ('creating','pending')
               and reservation_expires_at <= now()) desc,
              checked_at nulls first, reservation_expires_at, id
     limit 3
       for update skip locked
  )
  update public.envelope_orders o set checked_at = now()
    from candidates c where c.id = o.id
  returning o.*;
$function$;
revoke all on function public.claim_envelope_reconciliation()
  from public, anon, authenticated;
grant execute on function public.claim_envelope_reconciliation()
  to service_role;

-- Credito de frete adiado disponivel para a data alvo: pago/empresa em data
-- anterior, sem etiqueta postada/entregue na origem, sem recibo reaproveitado
-- em outra data e sem envio anterior separado ainda precisando dele.
create or replace function public.deferred_freight_credit(
  p_customer uuid, p_day date)
returns uuid
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_credit uuid;
begin
  if p_customer is null or p_day is null or p_day < v_today then
    return null;
  end if;
  -- Existe envio anterior separado (antes da data alvo) ainda precisando
  -- de frete: o credito pertence a ele, nao a data alvo.
  if public.earlier_freight_need(p_customer, p_day) then
    return null;
  end if;
  if exists(select 1 from public.shipment_freight_obligations o
             where o.customer_id = p_customer
               and o.status in ('due','reserved')
               and o.shipping_date >= v_today
               and o.shipping_date < p_day) then
    return null;
  end if;

  select o.id into v_credit
    from public.shipment_freight_obligations o
   where o.customer_id = p_customer
     and o.status in ('paid','company')
     and o.shipping_date < p_day
     and not exists(select 1 from public.shipment_freight_obligations x
                     where x.customer_id = p_customer and x.id <> o.id
                       and x.status in ('paid','company')
                       and ((o.charge_id is not null and x.charge_id = o.charge_id)
                         or (o.envelope_order_id is not null
                             and x.envelope_order_id = o.envelope_order_id)
                         or (o.store_order_id is not null
                             and x.store_order_id = o.store_order_id)))
     and not exists(select 1 from public.shipments s
                     where s.customer_id = p_customer
                       and s.batch_date = o.shipping_date
                       and (s.status in ('posted','delivered')
                            or s.posted_at is not null
                            or s.delivered_at is not null))
     and (o.shipping_date < v_today
          or ((select count(*) from public.lots
                where customer_id = p_customer
                  and shipping_date = o.shipping_date
                  and status = 'paid' and shipped_at is null)
            + (select count(*) from public.logistics_pending
                where customer_id = p_customer
                  and shipping_date = o.shipping_date
                  and cancelled_at is null)
            + (select count(*) from public.store_orders so
                where so.customer_id = p_customer
                  and so.shipping_date = o.shipping_date
                  and so.payment_status = 'paid'
                  and so.fulfillment_status <> 'fulfilled'
                  and exists(select 1 from public.store_order_items i
                              where i.order_id = so.id
                                and i.delivery_kind = 'physical'))) = 0)
   order by o.shipping_date desc
   limit 1;
  return v_credit;
end $function$;
revoke all on function public.deferred_freight_credit(uuid, date)
  from public, anon, authenticated;
grant execute on function public.deferred_freight_credit(uuid, date)
  to service_role;

-- O Pix pendente do pacotinho embute frete que o credito adiado ja cobre?
create or replace function public.envelope_deferred_freight_credit(
  p_customer uuid, p_day date)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select public.deferred_freight_credit(p_customer, p_day) is not null;
$function$;
revoke all on function public.envelope_deferred_freight_credit(uuid, date)
  from public, anon, authenticated;
grant execute on function public.envelope_deferred_freight_credit(uuid, date)
  to service_role;

-- Reconciliacao com data alvo opcional (cotacao): sem obrigacao na data
-- alvo, o credito adiado muda direto para ela em vez de cobrar de novo.
create or replace function public.reconcile_freight_credit(
  p_customer uuid, p_target_day date default null)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_due public.shipment_freight_obligations%rowtype;
  v_credit_id uuid;
  v_credit public.shipment_freight_obligations%rowtype;
  v_moved integer := 0;
  v_guard integer := 0;
begin
  if p_customer is null then return 0; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_customer::text, 0));

  loop
    v_guard := v_guard + 1;
    exit when v_guard > 20;

    select * into v_due
      from public.shipment_freight_obligations
     where customer_id = p_customer
       and status = 'due'
       and shipping_date >= v_today
     order by shipping_date
     limit 1
       for update;
    exit when not found;

    -- Frete ja embutido em cobranca/Pix pendente para essa data: nao mexer.
    if exists(select 1 from public.charges c
               where c.customer_id = p_customer and c.freight_amount > 0
                 and c.status in ('pending','in_process')
                 and public.charge_freight_shipping_date(c.id) = v_due.shipping_date)
       or exists(select 1 from public.store_orders s
                  where s.customer_id = p_customer and s.freight_amount > 0
                    and s.shipping_date = v_due.shipping_date
                    and s.payment_status in ('creating','pending','partially_refunded','payment_review'))
       or exists(select 1 from public.envelope_orders e
                  where e.customer_id = p_customer
                    and (e.kind = 'freight' or e.freight_cents > 0)
                    and e.shipping_date = v_due.shipping_date
                    and e.status in ('creating','pending','review'))
    then
      exit;
    end if;

    v_credit_id := public.deferred_freight_credit(p_customer, v_due.shipping_date);
    exit when v_credit_id is null;

    select * into v_credit
      from public.shipment_freight_obligations
     where id = v_credit_id
       for update;

    update public.shipment_freight_obligations
       set status = 'cancelled', updated_at = now()
     where id = v_due.id;
    update public.shipment_freight_obligations
       set shipping_date = v_due.shipping_date,
           reason = coalesce(reason || ' | ', '')
             || 'Credito de frete reconciliado automaticamente: pago para '
             || to_char(v_credit.shipping_date, 'DD/MM/YYYY')
             || ', sem etiqueta postada, transferido para '
             || to_char(v_due.shipping_date, 'DD/MM/YYYY') || '.',
           updated_at = now()
     where id = v_credit.id;
    v_moved := v_moved + 1;
  end loop;

  -- Cotacao de data sem obrigacao: transfere o credito adiado direto para
  -- ela (sem criar 'due' intermediario) para nao cobrar frete novo.
  if p_target_day is not null and p_target_day >= v_today
     and not exists(select 1 from public.shipment_freight_obligations
                     where customer_id = p_customer
                       and shipping_date = p_target_day
                       and status in ('due','reserved','paid','company'))
     and not exists(select 1 from public.charges c
                     where c.customer_id = p_customer and c.freight_amount > 0
                       and c.status in ('pending','in_process')
                       and public.charge_freight_shipping_date(c.id) = p_target_day)
     and not exists(select 1 from public.store_orders s
                     where s.customer_id = p_customer and s.freight_amount > 0
                       and s.shipping_date = p_target_day
                       and s.payment_status in ('creating','pending','partially_refunded','payment_review'))
     and not exists(select 1 from public.envelope_orders e
                     where e.customer_id = p_customer
                       and (e.kind = 'freight' or e.freight_cents > 0)
                       and e.shipping_date = p_target_day
                       and e.status in ('creating','pending','review'))
  then
    v_credit_id := public.deferred_freight_credit(p_customer, p_target_day);
    if v_credit_id is not null then
      select * into v_credit
        from public.shipment_freight_obligations
       where id = v_credit_id
         for update;
      update public.shipment_freight_obligations
         set shipping_date = p_target_day,
             reason = coalesce(reason || ' | ', '')
               || 'Credito de frete reconciliado automaticamente: pago para '
               || to_char(v_credit.shipping_date, 'DD/MM/YYYY')
               || ', sem etiqueta postada, transferido para '
               || to_char(p_target_day, 'DD/MM/YYYY') || '.',
             updated_at = now()
       where id = v_credit.id;
      v_moved := v_moved + 1;
    end if;
  end if;

  return v_moved;
end $function$;
revoke all on function public.reconcile_freight_credit(uuid, date)
  from public, anon, authenticated;
grant execute on function public.reconcile_freight_credit(uuid, date)
  to service_role;
drop function if exists public.reconcile_freight_credit(uuid);

-- Cotacao unificada reconcilia mirando a data cotada.
create or replace function public.freight_unified_quote(
  p_customer uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare o public.shipment_freight_obligations%rowtype;
begin
  perform public.freight_obligation_sync(p_customer, p_day);
  perform public.reconcile_freight_credit(p_customer, p_day);
  select * into o from public.shipment_freight_obligations
   where customer_id = p_customer and shipping_date = p_day
     and status in ('due','reserved','paid','company');
  if found and o.status in ('paid','company','reserved') then
    return jsonb_build_object('status', o.status, 'amount_cents', 0,
      'shipping_date', p_day, 'origin_modality', o.origin_modality,
      'paid_modality', o.paid_modality,
      'reserved_modality', o.reserved_modality);
  end if;
  if exists(select 1 from public.available_shipment_freight(p_customer, p_day))
     or exists(select 1 from public.available_store_freight(p_customer, p_day))
     or exists(select 1 from public.available_envelope_freight(p_customer, p_day))
  then
    return jsonb_build_object('status', 'paid', 'amount_cents', 0,
      'shipping_date', p_day);
  end if;
  if exists(select 1 from public.charges c where c.customer_id = p_customer
       and c.freight_amount > 0 and c.status in ('pending','in_process')
       and public.charge_freight_shipping_date(c.id) = p_day)
     or exists(select 1 from public.store_orders s where s.customer_id = p_customer
       and s.freight_amount > 0 and s.shipping_date = p_day
       and s.payment_status in ('creating','pending','partially_refunded','payment_review'))
     or exists(select 1 from public.envelope_orders e where e.customer_id = p_customer
       and (e.kind = 'freight' or e.freight_cents > 0) and e.shipping_date = p_day
       and e.status in ('creating','pending','review'))
  then
    return jsonb_build_object('status', 'reserved', 'amount_cents', 0,
      'shipping_date', p_day);
  end if;
  return jsonb_build_object('status', 'due', 'amount_cents', 2000,
    'shipping_date', p_day, 'origin_modality', o.origin_modality);
end $function$;

commit;
