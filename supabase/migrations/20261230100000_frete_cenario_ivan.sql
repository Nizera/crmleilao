-- Cenario Ivan Lopes (30/12/2026): 28 lotes pagos com envio em
-- 29/12 e frete de 29/12 liberado/pago por fora em 30/12. Como a
-- data ja tinha passado e existia obrigacao devida em 05/01, a
-- reconciliacao tratou o frete pago de 29/12 como credito adiado e
-- transferiu para 05/01, mesmo com toda a mercadoria ainda
-- despachavel em 29/12. A saida por motoboy foi barrada por
-- "frete pendente" na data do material.
--
-- Causa: deferred_freight_credit liberava qualquer obrigacao
-- paga/empresa de data passada como credito adiado
-- (o.shipping_date < v_today), sem olhar se ainda havia
-- mercadoria despachavel naquela data. Data passada nao e
-- adiamento: adiamento e nao sobrar nada para sair na data.
--
-- Correcao: credito so e adiado quando freight_dispatchable_count
-- da data de origem e zero (lotes, itens fisicos e loja ja
-- consideram etiqueta liberada/postada/entregue). Com mercadoria
-- esperando na data, o frete pago fica amarrado nela, seja ela
-- passada, de hoje ou futura. Sem mercadoria, a transferencia
-- legitima para a proxima data continua igual.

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
     and not exists(select 1 from public.shipments cs
                     where cs.id = o.consumed_shipment_id
                       and cs.status <> 'cancelled')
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
                       and s.status <> 'cancelled')
     -- Cenario Ivan: mercadoria despachavel na data de origem
     -- amarra o frete pago nela, mesmo com a data ja passada.
     and public.freight_dispatchable_count(p_customer, o.shipping_date) = 0
   order by o.shipping_date desc
   limit 1;
  return v_credit;
end $function$;
revoke all on function public.deferred_freight_credit(uuid, date)
  from public, anon, authenticated;
grant execute on function public.deferred_freight_credit(uuid, date)
  to service_role;
