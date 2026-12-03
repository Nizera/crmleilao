begin;
create function public.is_company_envelope_package(p_shipment uuid) returns boolean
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
 and (o.shipment_id=s.id or (s.content_snapshot is null and o.shipment_id is null and o.created_at<((s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo')))));
$$;
revoke all on function public.is_company_envelope_package(uuid) from public,anon,authenticated;
grant execute on function public.is_company_envelope_package(uuid) to service_role;

create or replace function public.claim_shipment_freight(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; credit uuid;
begin
 select * into s from public.shipments where id=p_shipment for update;
 if not found or s.status<>'pending' then raise exception 'Envio indisponível.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.customer_id::text,0));
 if not exists(select 1 from public.logistics_pending where customer_id=s.customer_id and source_kind='envelope' and shipping_date<=s.batch_date and cancelled_at is null and (shipment_id=s.id or (s.content_snapshot is null and shipment_id is null))) then
  perform public.claim_shipment_freight_before_envelopes(s.id); return;
 end if;
 perform public.assert_envelope_shipping_ready(s.customer_id,s.batch_date,s.id);
 if public.is_company_envelope_package(s.id) then
  update public.shipments set freight_payer='company' where id=s.id; return;
 end if;
 if exists(select 1 from public.available_shipment_freight(s.customer_id)) or exists(select 1 from public.available_store_freight(s.customer_id))
 or exists(select 1 from public.shipment_freight_usage where shipment_id=s.id) or exists(select 1 from public.shipment_store_freight_usage where shipment_id=s.id) then
  perform public.claim_shipment_freight_before_envelopes(s.id); return;
 end if;
 select id into credit from public.envelope_orders o where o.customer_id=s.customer_id and o.kind='freight' and o.status='paid'
 and (o.shipment_id is null or o.shipment_id=s.id or exists(select 1 from public.shipments old where old.id=o.shipment_id and old.status='cancelled')) order by o.created_at limit 1 for update;
 if not found then raise exception 'O frete de R$ 20 deste envio ainda não foi pago.'; end if;
 update public.envelope_orders set shipment_id=s.id where id=credit;
 update public.shipments set freight_payer='customer' where id=s.id;
end; $$;
create or replace function public.assert_shipment_freight(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype;
begin
 select * into s from public.shipments where id=p_shipment;
 if not exists(select 1 from public.logistics_pending where shipment_id=s.id and source_kind='envelope') then
  perform public.assert_shipment_freight_before_envelopes(s.id); return;
 end if;
 perform public.assert_envelope_shipping_ready(s.customer_id,s.batch_date,s.id);
 perform public.assert_shipment_raffle_payments(s.id);
 if s.freight_payer='company' and public.is_company_envelope_package(s.id) then return; end if;
 if exists(select 1 from public.envelope_orders where shipment_id=s.id and kind='freight' and status='paid') then return; end if;
 perform public.assert_shipment_freight_before_envelopes(s.id);
end; $$;
create or replace function public.envelope_dashboard(p_from date,p_to date) returns jsonb
language sql stable security definer set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents) filter(where kind='pack' and paid_at is not null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null),0),
 'freight_cents',coalesce(sum(amount_cents-fee_cents-refunded_cents) filter(where kind='freight' and paid_at is not null),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid'),0),
 'orders',count(*) filter(where kind='pack' and status='paid'),
 'review_cents',coalesce(sum(amount_cents) filter(where status='review'),0),
 'opened',(select count(*) from public.envelope_units where opened_at>=p_from::timestamp at time zone 'America/Sao_Paulo' and opened_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo'),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select rarity,count(*) quantity from public.envelope_units where opened_at>=p_from::timestamp at time zone 'America/Sao_Paulo' and opened_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo' group by rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from::timestamp at time zone 'America/Sao_Paulo' and coalesce(paid_at,created_at)<(p_to+1)::timestamp at time zone 'America/Sao_Paulo';
$$;
revoke all on function public.envelope_dashboard(date,date) from public,anon,authenticated;
grant execute on function public.envelope_dashboard(date,date) to service_role;

commit;
