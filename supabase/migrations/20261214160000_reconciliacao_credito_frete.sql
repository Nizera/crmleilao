-- Reconciliacao de credito de frete (caso Simei/Paulo Roberto, 14/12/2026).
-- Frete ja pago (ou liberado pela empresa) numa data de envio anterior, sem
-- etiqueta postada naquela data, nao pode virar pendencia de novo na proxima
-- data: o credito acompanha o adiamento automaticamente.
-- Regras de seguranca:
--  * so transfere para obrigacao 'due' de data atual/futura;
--  * origem precisa ser anterior ao destino, sem envio postado/entregue nela;
--  * se a origem ainda e futura/atual e restam itens despachaveis nela, nao
--    transfere (o frete ainda vai ser consumido la);
--  * obrigacao 'reserved' (frete embutido em Pix pendente) nunca e tocada:
--    espera o Pix vencer/pagar para nao cobrar duas vezes;
--  * a obrigacao paga muda de data (nao duplica): o recibo original e
--    reaproveitado e o credito nao pode ser reusado numa terceira data.

create or replace function public.reconcile_freight_credit(p_customer uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_due public.shipment_freight_obligations%rowtype;
  v_credit public.shipment_freight_obligations%rowtype;
  v_moved integer := 0;
  v_guard integer := 0;
begin
  if p_customer is null then return 0; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));

  loop
    v_guard := v_guard + 1;
    exit when v_guard > 20;

    -- Proxima obrigacao devida (atual/futura) do cliente.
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

    -- Credito pago/empresa de data anterior, nao consumido.
    select * into v_credit
      from public.shipment_freight_obligations o
     where o.customer_id = p_customer
       and o.status in ('paid','company')
       and o.shipping_date < v_due.shipping_date
       -- recibo ja reaproveitado em outra data (liberacao manual antiga)
       -- nao pode gerar credito de novo
       and not exists(select 1 from public.shipment_freight_obligations x
                       where x.customer_id = p_customer and x.id <> o.id
                         and x.status in ('paid','company')
                         and ((o.charge_id is not null and x.charge_id = o.charge_id)
                           or (o.envelope_order_id is not null
                               and x.envelope_order_id = o.envelope_order_id)
                           or (o.store_order_id is not null
                               and x.store_order_id = o.store_order_id)))
       -- etiqueta postada/entregue na origem consome o frete
       and not exists(select 1 from public.shipments s
                       where s.customer_id = p_customer
                         and s.batch_date = o.shipping_date
                         and (s.status in ('posted','delivered')
                              or s.posted_at is not null
                              or s.delivered_at is not null))
       -- origem atual/futura com item despachavel restante ainda consome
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
     limit 1
       for update;
    exit when not found;

    -- Cancela a cobranca duplicada e move o credito (mesmo recibo).
    update public.shipment_freight_obligations
       set status = 'cancelled', updated_at = now()
     where id = v_due.id;
    update public.shipment_freight_obligations
       set shipping_date = v_due.shipping_date,
           reason = coalesce(reason || ' | ', '')
             || 'Credito de frete reconciliado automaticamente: pago para '
             || to_char(v_credit.shipping_date,'DD/MM/YYYY')
             || ', sem etiqueta postada, transferido para '
             || to_char(v_due.shipping_date,'DD/MM/YYYY') || '.',
           updated_at = now()
     where id = v_credit.id;
    v_moved := v_moved + 1;
  end loop;

  return v_moved;
end $function$;

revoke all on function public.reconcile_freight_credit(uuid)
  from public, anon, authenticated;
grant execute on function public.reconcile_freight_credit(uuid) to service_role;

-- Hook generico: qualquer mudanca que possa liberar credito ou criar
-- pendencia chama a reconciliacao do cliente afetado.
create or replace function public.reconcile_freight_credit_trigger()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  perform public.reconcile_freight_credit(new.customer_id);
  return new;
end $function$;

revoke all on function public.reconcile_freight_credit_trigger()
  from public, anon, authenticated;

-- Alterar envio / cancelar lote (qualquer caminho, nao so a funcao oficial).
drop trigger if exists zz_reconcile_freight_credit on public.lots;
create trigger zz_reconcile_freight_credit
  after update of shipping_date, status on public.lots
  for each row execute function public.reconcile_freight_credit_trigger();

-- Premio criado/adiado/cancelado (roda depois de ensure_raffle_freight_obligation).
drop trigger if exists zz_reconcile_freight_credit on public.logistics_pending;
create trigger zz_reconcile_freight_credit
  after insert or update of shipping_date, cancelled_at on public.logistics_pending
  for each row execute function public.reconcile_freight_credit_trigger();

-- Etiqueta cancelada libera o credito daquela data.
drop trigger if exists zz_reconcile_freight_credit on public.shipments;
create trigger zz_reconcile_freight_credit
  after update of status, cancelled_at on public.shipments
  for each row execute function public.reconcile_freight_credit_trigger();

-- Loja e pacotinho mudando de data/status.
drop trigger if exists zz_reconcile_freight_credit on public.store_orders;
create trigger zz_reconcile_freight_credit
  after update of shipping_date, payment_status on public.store_orders
  for each row execute function public.reconcile_freight_credit_trigger();

drop trigger if exists zz_reconcile_freight_credit on public.envelope_orders;
create trigger zz_reconcile_freight_credit
  after update of shipping_date, status on public.envelope_orders
  for each row execute function public.reconcile_freight_credit_trigger();

-- Rede de seguranca: a cotacao unificada (usada na emissao de etiqueta e nos
-- checkouts) reconcilia antes de responder, cobrindo qualquer caminho que
-- nao passe pelos triggers acima e o Pix reservado que acabou de vencer.
create or replace function public.freight_unified_quote(p_customer uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare o public.shipment_freight_obligations%rowtype;
begin
  perform public.freight_obligation_sync(p_customer,p_day);
  perform public.reconcile_freight_credit(p_customer);
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company');
  if found and o.status in('paid','company','reserved') then
    return jsonb_build_object('status',o.status,'amount_cents',0,
      'shipping_date',p_day,'origin_modality',o.origin_modality,
      'paid_modality',o.paid_modality,'reserved_modality',o.reserved_modality);
  end if;
  if exists(select 1 from public.available_shipment_freight(p_customer,p_day))
     or exists(select 1 from public.available_store_freight(p_customer,p_day))
     or exists(select 1 from public.available_envelope_freight(p_customer,p_day))
  then return jsonb_build_object('status','paid','amount_cents',0,'shipping_date',p_day); end if;
  if exists(select 1 from public.charges c where c.customer_id=p_customer
       and c.freight_amount>0 and c.status in('pending','in_process')
       and public.charge_freight_shipping_date(c.id)=p_day)
     or exists(select 1 from public.store_orders s where s.customer_id=p_customer
       and s.freight_amount>0 and s.shipping_date=p_day
       and s.payment_status in('creating','pending','partially_refunded','payment_review'))
     or exists(select 1 from public.envelope_orders e where e.customer_id=p_customer
       and (e.kind='freight' or e.freight_cents>0) and e.shipping_date=p_day
       and e.status in('creating','pending','review'))
  then return jsonb_build_object('status','reserved','amount_cents',0,'shipping_date',p_day); end if;
  return jsonb_build_object('status','due','amount_cents',2000,'shipping_date',p_day,
    'origin_modality',o.origin_modality);
end $function$;
