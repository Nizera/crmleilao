-- Correção urgente 09/12/2026: cliente não conseguia gerar Pix dos lotes
-- quando o frete único do envio já estava pago/reservado em outra
-- modalidade (pacotinho com frete embutido, loja, rifa). A trigger
-- require_lot_period_freight só reconhecia créditos legados
-- (charges/store_orders/envelope kind='freight') e ignorava a obrigação
-- unificada shipment_freight_obligations. Além disso,
-- get_due_freight_periods só olhava o primeiro lote: com lotes em duas
-- datas de envio, o frete da segunda data não era cobrado nem liberado.
-- E envelope_shipping_queue_states estava STABLE chamando função que faz
-- UPDATE (freight_obligation_sync), gerando 25006 no PostgREST.

-- 1) Trigger reconhece a obrigação unificada paga/empresa/reservada e o
--    frete embutido pendente em pacotinho (kind='pack', freight_cents>0)
--    ou em outra cobrança Pix pendente da mesma data.
create or replace function public.require_lot_period_freight()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
 if new.charge_id is null or new.charge_id is not distinct from old.charge_id then return new;end if;
 if new.arremate_value=0 and new.voucher_amount=0 then return new;end if;
 if exists(select 1 from public.lot_freight_waivers w where w.lot_id=new.id and w.customer_id=new.customer_id) then return new;end if;
 if new.shipping_date is not null then
   perform public.freight_obligation_sync(new.customer_id,new.shipping_date);
 end if;
 if not exists(select 1 from public.available_shipment_freight(new.customer_id,new.shipping_date))
 and not exists(select 1 from public.available_store_freight(new.customer_id,new.shipping_date))
 and not exists(select 1 from public.available_envelope_freight(new.customer_id,new.shipping_date))
 and not exists(select 1 from public.shipment_freight_obligations o
   where o.customer_id=new.customer_id
     and (new.shipping_date is null or o.shipping_date=new.shipping_date)
     and o.status in('paid','company','reserved'))
 and not exists(select 1 from public.charge_freight_items where customer_id=new.customer_id and charge_id=new.charge_id and status in('pending','in_process','approved'))
 and not exists(select 1 from public.charges c where c.customer_id=new.customer_id
   and c.id<>new.charge_id and c.freight_amount>0
   and c.status in('pending','in_process')
   and (new.shipping_date is null or public.charge_freight_shipping_date(c.id)=new.shipping_date))
 and not exists(select 1 from public.store_orders where customer_id=new.customer_id and freight_amount>0
   and payment_status in('creating','pending','partially_refunded','payment_review')
   and (new.shipping_date is null or shipping_date is null or shipping_date=new.shipping_date))
 and not exists(select 1 from public.envelope_orders where customer_id=new.customer_id
   and (kind='freight' or freight_cents>0)
   and status in('creating','pending','review')
   and (new.shipping_date is null or shipping_date is null or shipping_date=new.shipping_date))
 then raise exception 'O frete de R$20 do envio acumulado deve acompanhar o pagamento dos lotes.';end if;
 return new;
end $function$;

-- 2) Frete devido por data de envio: uma linha para cada data distinta
--    dos lotes elegíveis cuja cotação unificada esteja 'due', mais a
--    obrigação de rifa devida em data sem lote elegível.
create or replace function public.get_due_freight_periods(p_customer uuid)
returns table(freight_period date, first_lot_id uuid, freight_amount numeric)
language plpgsql
security definer
set search_path to ''
as $function$
declare rec record; ob public.shipment_freight_obligations%rowtype; q jsonb;
begin
  for rec in
    select l.shipping_date as day,
           (array_agg(l.id order by l.created_at,l.id))[1] as first_id
      from public.lots l
     where l.customer_id=p_customer and l.status in('pending_payment','paid')
       and l.shipping_date is not null
       and (l.arremate_value>0 or l.voucher_amount>0)
       and not exists(select 1 from public.lot_freight_waivers w
         where w.lot_id=l.id and w.customer_id=l.customer_id)
       and not exists(select 1 from public.shipment_lots sl
         join public.shipments s on s.id=sl.shipment_id
         where sl.lot_id=l.id and s.status<>'cancelled')
     group by l.shipping_date
     order by l.shipping_date
  loop
    q:=public.freight_unified_quote(p_customer,rec.day);
    if q->>'status'='due' then
      return query select rec.day-7,rec.first_id,20::numeric;
    end if;
  end loop;
  select o.* into ob from public.shipment_freight_obligations o
   where o.customer_id=p_customer and o.origin_modality='raffle'
     and o.status='due'
     and not exists(select 1 from public.lots l
       where l.customer_id=p_customer and l.status in('pending_payment','paid')
         and l.shipping_date=o.shipping_date
         and (l.arremate_value>0 or l.voucher_amount>0))
   order by o.shipping_date,o.created_at limit 1;
  if found then
    q:=public.freight_unified_quote(p_customer,ob.shipping_date);
    if q->>'status'='due' then
      return query select ob.shipping_date-7,null::uuid,20::numeric;
    end if;
  end if;
  return;
end $function$;

-- 3) Reserva soma o frete de todas as datas (antes total era fixo em 20).
create or replace function public.reserve_charge_freights(p_charge uuid, p_lots uuid[])
returns numeric
language plpgsql
security definer
set search_path to ''
as $function$
declare c public.charges%rowtype; f record; total numeric:=0; day date; modality text;
begin
  select * into c from public.charges where id=p_charge for update;
  if not found or c.status<>'pending' then raise exception 'Cobrança indisponível.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(c.customer_id::text,0));
  if exists(select 1 from public.charge_freight_items where charge_id=c.id) then
    return (select sum(freight_amount) from public.charge_freight_items where charge_id=c.id);
  end if;
  if exists(select 1 from public.lots where id=any(p_lots)
     and (customer_id<>c.customer_id or status<>'pending_payment'))
  then raise exception 'Revise os lotes do cliente.'; end if;
  for f in select * from public.get_due_freight_periods(c.customer_id) loop
    if f.first_lot_id is not null
       and exists(select 1 from public.lots where id=f.first_lot_id and status='pending_payment')
       and not(f.first_lot_id=any(p_lots))
    then raise exception 'Inclua todos os lotes pendentes no pagamento acumulado.'; end if;
    day:=f.freight_period+7;
    select case when origin_modality='raffle' and f.first_lot_id is null
                then 'raffle' else 'auction' end
      into modality from public.shipment_freight_obligations
     where customer_id=c.customer_id and shipping_date=day
       and status in('due','reserved','paid','company');
    modality:=coalesce(modality,'auction');
    if public.freight_obligation_reserve(c.customer_id,day,modality,c.id,null,null)=0
    then continue; end if;
    insert into public.charge_freight_items(
      charge_id,customer_id,freight_period,freight_amount,first_lot_id,status)
    values(c.id,c.customer_id,f.freight_period,20,f.first_lot_id,c.status);
    total:=total+20;
  end loop;
  update public.charges set freight_amount=total,
    freight_period=(select min(freight_period) from public.charge_freight_items where charge_id=c.id),
    amount=coalesce((select sum(arremate_value) from public.lots where id=any(p_lots)),0)+total
   where id=c.id;
  return total;
end $function$;

-- 4) envelope_shipping_queue_states não pode ser STABLE: a cotação
--    sincroniza obrigações com UPDATE. Volátil evita o 25006
--    (read-only transaction) do PostgREST na tela de Envios.
create or replace function public.envelope_shipping_queue_states(p_customers uuid[], p_day date)
returns table(customer_id uuid, quote jsonb)
language sql
security definer
set search_path to ''
as $function$
 select cid,public.envelope_freight_quote(cid,p_day) from unnest(p_customers) cid;
$function$;
