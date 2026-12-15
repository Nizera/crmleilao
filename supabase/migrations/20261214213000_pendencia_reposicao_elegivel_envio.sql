-- Pacote só de pendências: figurinhas de pacotinho (envelope) e prêmios de
-- rifa acompanhados de reposição/sorteio (replacement) são elegíveis.
-- Antes, raffle_only_package rejeitava qualquer item que não fosse raffle,
-- então prêmio pago + reposição caía em "nenhum item elegível" na emissão.
create or replace function public.raffle_only_package(p_customer uuid,p_day date,p_shipment uuid default null) returns boolean
language sql stable security definer set search_path='' as $$
 select p_customer is not null and p_day is not null
 and not exists(select 1 from public.shipment_lots where shipment_id=p_shipment)
 and not exists(select 1 from public.lots l where l.customer_id=p_customer and l.status='paid' and coalesce(l.shipping_date,p_day)<=p_day
  and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id where sl.lot_id=l.id and s.status<>'cancelled'))
 and not exists(select 1 from public.store_orders o where o.customer_id=p_customer and o.payment_status='paid' and o.fulfillment_status<>'fulfilled'
  and (o.shipment_id is null or o.shipment_id=p_shipment) and o.created_at<((p_day+1)::timestamp at time zone 'America/Sao_Paulo')
  and exists(select 1 from public.store_order_items i where i.order_id=o.id and i.delivery_kind='physical'))
 and exists(select 1 from public.logistics_pending l where l.customer_id=p_customer and l.shipping_date<=p_day and l.cancelled_at is null and (l.shipment_id is null or l.shipment_id=p_shipment))
 and not exists(select 1 from public.logistics_pending l left join public.raffle_awards a on a.logistics_id=l.id left join public.raffle_orders o on o.id=a.order_id
  where l.customer_id=p_customer and l.shipping_date<=p_day and l.cancelled_at is null and (l.shipment_id is null or l.shipment_id=p_shipment)
  and (l.source_kind not in('raffle','replacement') or (l.source_kind='raffle' and o.status is distinct from 'paid')));
$$;
