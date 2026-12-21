-- Correcao bug frete 21/12/2026 (caso Jean / envio 22/12).
-- 1) deferred_freight_credit nao transfere credito de data que ja tem
--    etiqueta/envio nao cancelado (antes so bloqueava postado/entregue e a
--    reconciliacao rodava entre emissao e postagem, roubando o credito).
-- 2) available_*_freight: credito cuja data pretendida ja teve envio
--    postado/entregue esta consumido, mesmo sem shipment_freight_usage.
-- 3) Remove overload reconcile_freight_credit(uuid): a versao vigente e
--    (uuid, date default null); as duas juntas tornam a chamada com um
--    argumento ambigua ("function ... is not unique") e quebram a
--    sincronizacao de envios.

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
     and not exists(select 1 from public.shipment_freight_obligations x
                     where x.customer_id = p_customer and x.id <> o.id
                       and x.status in ('paid','company')
                       and ((o.charge_id is not null and x.charge_id = o.charge_id)
                         or (o.envelope_order_id is not null
                             and x.envelope_order_id = o.envelope_order_id)
                         or (o.store_order_id is not null
                             and x.store_order_id = o.store_order_id)))
     -- etiqueta emitida na origem consome o frete (bug 21/12/2026)
     and not exists(select 1 from public.shipments s
                     where s.customer_id = p_customer
                       and s.batch_date = o.shipping_date
                       and s.status <> 'cancelled')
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

drop function if exists public.reconcile_freight_credit(uuid);

create or replace function public.available_shipment_freight(p_customer uuid, p_day date)
returns table(charge_id uuid) language sql stable security definer set search_path='' as $$
 select c.id from public.charges c
 where c.customer_id=p_customer and c.status='approved' and c.freight_amount>0
 and not exists(select 1 from public.shipment_freight_usage u
   join public.shipments s on s.id=u.shipment_id
   where u.charge_id=c.id and s.status<>'cancelled')
 and not exists(select 1 from public.shipments s
   where s.customer_id=p_customer
     and s.batch_date=public.charge_freight_shipping_date(c.id)
     and s.batch_date < p_day
     and (s.status in ('posted','delivered') or s.posted_at is not null))
 and (p_day is null
   or public.charge_freight_shipping_date(c.id) is null
   or public.charge_freight_shipping_date(c.id) <= p_day)
 and not (public.charge_freight_shipping_date(c.id) < p_day
   and public.earlier_freight_need(p_customer,p_day))
 order by c.paid_at nulls last,c.created_at,c.id;
$$;
revoke all on function public.available_shipment_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_shipment_freight(uuid,date) to service_role;

create or replace function public.available_store_freight(p_customer uuid, p_day date)
returns table(order_id uuid) language sql stable security definer set search_path='' as $$
 select o.id from public.store_orders o
 where o.customer_id=p_customer and o.payment_status='paid' and o.freight_amount>0
 and not exists(select 1 from public.shipment_store_freight_usage u
   join public.shipments s on s.id=u.shipment_id
   where u.order_id=o.id and s.status<>'cancelled')
 and not exists(select 1 from public.shipments s
   where s.customer_id=p_customer and s.batch_date=o.shipping_date
     and s.batch_date < p_day
     and (s.status in ('posted','delivered') or s.posted_at is not null))
 and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 and not (o.shipping_date < p_day and public.earlier_freight_need(p_customer,p_day))
 order by o.paid_at nulls last,o.created_at,o.id;
$$;
revoke all on function public.available_store_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_store_freight(uuid,date) to service_role;

create or replace function public.available_envelope_freight(p_customer uuid, p_day date)
returns table(order_id uuid) language sql stable security definer set search_path='' as $$
 select o.id from public.envelope_orders o
 where o.customer_id=p_customer and o.kind='freight' and o.status='paid'
 and (o.shipment_id is null
   or exists(select 1 from public.shipments s where s.id=o.shipment_id and s.status='cancelled'))
 and not exists(select 1 from public.shipments s
   where s.customer_id=p_customer and s.batch_date=o.shipping_date
     and s.batch_date < p_day
     and (s.status in ('posted','delivered') or s.posted_at is not null))
 and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 and not (o.shipping_date < p_day and public.earlier_freight_need(p_customer,p_day))
 order by o.created_at,o.id;
$$;
revoke all on function public.available_envelope_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_envelope_freight(uuid,date) to service_role;
