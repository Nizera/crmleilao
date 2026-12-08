-- Frete separado por data de envio.
--
-- Regra (Daniel, 07/12/2026): frete pago hoje para o próximo envio não pode
-- interferir no envio de amanhã já pago/incluído. Crédito de frete (cobrança
-- de lotes, loja ou pacotinhos) só libera/é consumido por envio com
-- batch_date >= data do envio daquele crédito. Crédito antigo acumulado
-- continua valendo para envio posterior; crédito legado sem data continua
-- valendo (não criamos débito retroativo).
begin;

-- Data de envio pretendida por um crédito de frete de cobrança de lotes:
-- menor shipping_date dos lotes da cobrança (lote de segunda já nasce com
-- a data do envio seguinte); sem lote vinculado, período + 7 dias
-- (freight_period é a terça de abertura do período; o envio é a terça
-- seguinte). Sem período e sem lote: legado sem data (null).
create or replace function public.charge_freight_shipping_date(p_charge uuid)
returns date language sql stable security definer set search_path='' as $$
  select coalesce(
    (select min(l.shipping_date) from public.lots l
      where l.charge_id = c.id
         or l.id in (select f.first_lot_id from public.charge_freight_items f
                      where f.charge_id = c.id and f.first_lot_id is not null)),
    c.freight_period + 7)
  from public.charges c where c.id = p_charge;
$$;
revoke all on function public.charge_freight_shipping_date(uuid) from public,anon,authenticated;
grant execute on function public.charge_freight_shipping_date(uuid) to service_role;

-- Crédito de data anterior está alocado ao envio aberto mais antigo: só
-- acumula para uma data posterior se não houver item/lote/loja de envio
-- anterior ainda em aberto (não vinculado, ou vinculado a envio pendente
-- daquela data). Item já liberado/postado não segura o crédito.
create or replace function public.earlier_freight_need(p_customer uuid, p_day date)
returns boolean language sql stable security definer set search_path='' as $$
  select p_day is not null and (
    exists(select 1 from public.logistics_pending p
      left join public.shipments s on s.id=p.shipment_id
      where p.customer_id=p_customer and p.cancelled_at is null
        and p.shipping_date is not null
        and greatest(p.shipping_date,
          public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date)) < p_day
        and (p.shipment_id is null or (s.status='pending' and s.batch_date < p_day)))
    or exists(select 1 from public.lots l
      where l.customer_id=p_customer and l.status in('paid','pending_payment')
        and (l.arremate_value>0 or l.voucher_amount>0)
        and l.shipping_date is not null
        and greatest(l.shipping_date,
          public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date)) < p_day
        and not exists(select 1 from public.shipment_lots sl
          join public.shipments s on s.id=sl.shipment_id
          where sl.lot_id=l.id and s.status<>'cancelled'
            and not (s.status='pending' and s.batch_date < p_day)))
    or exists(select 1 from public.store_orders o
      left join public.shipments s on s.id=o.shipment_id
      where o.customer_id=p_customer and o.payment_status='paid'
        and o.fulfillment_status<>'fulfilled'
        and o.shipping_date is not null
        and greatest(o.shipping_date,
          public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date)) < p_day
        and (o.shipment_id is null or (s.status='pending' and s.batch_date < p_day))
        and exists(select 1 from public.store_order_items i
          where i.order_id=o.id and i.delivery_kind='physical'))
  );
$$;
revoke all on function public.earlier_freight_need(uuid,date) from public,anon,authenticated;
grant execute on function public.earlier_freight_need(uuid,date) to service_role;

create or replace function public.available_shipment_freight(p_customer uuid, p_day date)
returns table(charge_id uuid) language sql stable security definer set search_path='' as $$
 select c.id from public.charges c
 where c.customer_id=p_customer and c.status='approved' and c.freight_amount>0
 and not exists(select 1 from public.shipment_freight_usage u
   join public.shipments s on s.id=u.shipment_id
   where u.charge_id=c.id and s.status<>'cancelled')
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
 and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 and not (o.shipping_date < p_day and public.earlier_freight_need(p_customer,p_day))
 order by o.created_at,o.id;
$$;
revoke all on function public.available_envelope_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_envelope_freight(uuid,date) to service_role;

-- Cotação do frete dos pacotinhos para UMA data de envio: crédito futuro
-- não torna esta data "paga"; pendência de outra data não bloqueia esta.
create or replace function public.envelope_freight_quote(p_customer uuid,p_day date) returns jsonb
language plpgsql security definer set search_path='' as $$
declare existing public.envelope_orders%rowtype;
declare next_batch date := public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date);
begin
 if exists(select 1 from public.lots l where l.customer_id=p_customer and l.status in('paid','pending_payment')
 and l.shipping_date<=p_day and not (p_day>next_batch and l.shipping_date<=next_batch)
 and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id where sl.lot_id=l.id and s.status<>'cancelled'))
 or exists(select 1 from public.logistics_pending p join public.raffle_awards a on a.logistics_id=p.id join public.raffle_orders o on o.id=a.order_id
 where p.customer_id=p_customer and p.source_kind='raffle' and p.shipping_date<=p_day
 and not (p_day>next_batch and p.shipping_date<=next_batch)
 and p.cancelled_at is null and p.shipment_id is null and o.status='paid')
 then return jsonb_build_object('status','included','amount_cents',0,'shipping_date',p_day); end if;
 if exists(select 1 from public.available_shipment_freight(p_customer,p_day))
 or exists(select 1 from public.available_store_freight(p_customer,p_day))
 or exists(select 1 from public.available_envelope_freight(p_customer,p_day))
 then return jsonb_build_object('status','paid','amount_cents',0,'shipping_date',p_day); end if;
 if exists(select 1 from public.charges c where c.customer_id=p_customer and c.freight_amount>0
   and c.status in('pending','in_process')
   and (public.charge_freight_shipping_date(c.id) is null
     or public.charge_freight_shipping_date(c.id)=p_day))
 or exists(select 1 from public.store_orders o where o.customer_id=p_customer and o.freight_amount>0
   and o.payment_status in('creating','pending') and o.shipment_id is null
   and (o.shipping_date is null or o.shipping_date=p_day))
 then return jsonb_build_object('status','existing','amount_cents',0,'shipping_date',p_day); end if;
 select * into existing from public.envelope_orders
 where customer_id=p_customer and kind='freight' and status in('creating','pending','review')
 and (shipping_date is null or shipping_date=p_day)
 order by created_at limit 1;
 return jsonb_build_object('status',case when found then 'awaiting' else 'due' end,'amount_cents',2000,'order_id',existing.id,'shipping_date',p_day);
end; $$;
revoke all on function public.envelope_freight_quote(uuid,date) from public,anon,authenticated;
grant execute on function public.envelope_freight_quote(uuid,date) to service_role;

-- Pagar o frete de uma data específica (ex.: próximo envio) mesmo com o
-- envio de amanhã já pago/incluído. Sem duplicar cobrança da mesma data.
create or replace function public.create_envelope_freight_order(p_customer uuid,p_request uuid,p_day date) returns uuid
language plpgsql security definer set search_path='' as $$
declare oid uuid; quote jsonb; fees numeric;
begin
 if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false) then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
 if p_day is null then raise exception 'Informe a data do envio do frete.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select id into oid from public.envelope_orders where customer_id=p_customer and request_key=p_request;
 if found then return oid; end if;
 if not exists(select 1 from public.logistics_pending p
   where p.customer_id=p_customer and p.source_kind='envelope'
     and p.shipment_id is null and p.cancelled_at is null
     and greatest(p.shipping_date, public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date)) = p_day)
 and not (p_day = public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date)
   and exists(select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id
     where u.customer_id=p_customer and o.status='paid' and u.logistics_id is null))
 then raise exception 'Não há pacotinhos aguardando envio nesta data.'; end if;
 quote:=public.envelope_freight_quote(p_customer,p_day);
 if quote->>'status'='awaiting' then return (quote->>'order_id')::uuid; end if;
 if quote->>'status'<>'due' then raise exception 'O frete deste envio já está pago ou incluído. Atualize a tela.'; end if;
 select fee_percent into fees from public.envelope_settings where id=true;
 insert into public.envelope_orders(customer_id,request_key,kind,quantity,snapshot,amount_cents,fee_percent,shipping_date)
 values(p_customer,p_request,'freight',1,'{}',2000,fees,p_day) returning id into oid;
 insert into public.envelope_events(order_id,event) values(oid,'created');
 return oid;
end; $$;
revoke all on function public.create_envelope_freight_order(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.create_envelope_freight_order(uuid,uuid,date) to service_role;

-- Compra sem data explícita: mira a primeira data em aberto com frete
-- devido/aguardando (amanhã pago não impede cobrar o próximo envio).
create or replace function public.create_envelope_order(p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text default 'pack') returns uuid
language plpgsql security definer set search_path='' as $$
declare cfg public.envelope_catalog%rowtype; oid uuid; day date; quote jsonb; fees numeric; candidate date;
begin
 if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false) then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select id into oid from public.envelope_orders where customer_id=p_customer and request_key=p_request;
 if found then return oid; end if;
 if p_kind='pack' and not coalesce((public.envelope_customer_access(p_customer)->>'sales_enabled')::boolean,false) then raise exception 'Pacotinhos temporariamente indisponíveis.'; end if;
 if p_kind not in('pack','freight') or p_quantity not between 1 and 10 then raise exception 'Confira o pacote e a quantidade.'; end if;
 day:=public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date);
 select fee_percent into fees from public.envelope_settings where id=true;
 if p_kind='freight' then
  if not exists(select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where u.customer_id=p_customer and o.status='paid' and
   (u.logistics_id is null or exists(select 1 from public.logistics_pending p where p.id=u.logistics_id and p.shipment_id is null and p.cancelled_at is null))) then raise exception 'Não há pacotinhos aguardando envio.'; end if;
  day:=null;
  for candidate in
    select distinct greatest(p.shipping_date,
      public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date)) as d
    from public.logistics_pending p
    where p.customer_id=p_customer and p.source_kind='envelope'
      and p.shipment_id is null and p.cancelled_at is null
    order by 1
  loop
    quote:=public.envelope_freight_quote(p_customer,candidate);
    if quote->>'status' in('due','awaiting') then day:=candidate; exit; end if;
  end loop;
  if day is null then
    day:=public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date);
    quote:=public.envelope_freight_quote(p_customer,day);
  end if;
  if quote->>'status'='awaiting' then return (quote->>'order_id')::uuid; end if;
  if quote->>'status'<>'due' then raise exception 'O frete já está pago ou incluído no seu envio. Atualize a tela.'; end if;
  insert into public.envelope_orders(customer_id,request_key,kind,quantity,snapshot,amount_cents,fee_percent,shipping_date)
  values(p_customer,p_request,'freight',1,'{}',2000,fees,day) returning id into oid;
 else
  select * into cfg from public.envelope_catalog where id=p_catalog and active for share;
  if not found then raise exception 'Pacotinho indisponível.'; end if;
  insert into public.envelope_orders(customer_id,request_key,kind,catalog_id,quantity,snapshot,amount_cents,fee_percent,shipping_date)
  values(p_customer,p_request,'pack',cfg.id,p_quantity,to_jsonb(cfg),cfg.price_cents*p_quantity,fees,day) returning id into oid;
 end if;
 insert into public.envelope_events(order_id,event) values(oid,'created');
 return oid;
end; $$;
revoke all on function public.create_envelope_order(uuid,uuid,text,integer,text) from public,anon,authenticated;
grant execute on function public.create_envelope_order(uuid,uuid,text,integer,text) to service_role;

-- Consumo: crédito futuro nunca é consumido por envio anterior.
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
 if exists(select 1 from public.available_shipment_freight(s.customer_id,s.batch_date))
 or exists(select 1 from public.available_store_freight(s.customer_id,s.batch_date))
 or exists(select 1 from public.shipment_freight_usage where shipment_id=s.id)
 or exists(select 1 from public.shipment_store_freight_usage where shipment_id=s.id) then
  perform public.claim_shipment_freight_before_envelopes(s.id); return;
 end if;
 select id into credit from public.envelope_orders o where o.customer_id=s.customer_id and o.kind='freight' and o.status='paid'
 and (o.shipping_date is null or o.shipping_date<=s.batch_date or o.shipment_id=s.id)
 and not (o.shipping_date < s.batch_date and o.shipment_id is distinct from s.id
   and public.earlier_freight_need(s.customer_id,s.batch_date))
 and (o.shipment_id is null or o.shipment_id=s.id or exists(select 1 from public.shipments old where old.id=o.shipment_id and old.status='cancelled')) order by o.created_at limit 1 for update;
 if not found then raise exception 'O frete de R$ 20 deste envio ainda não foi pago.'; end if;
 update public.envelope_orders set shipment_id=s.id where id=credit;
 update public.shipments set freight_payer='customer' where id=s.id;
end; $$;
revoke all on function public.claim_shipment_freight(uuid) from public,anon,authenticated;
grant execute on function public.claim_shipment_freight(uuid) to service_role;

create or replace function public.claim_shipment_freight_before_prize(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype;credit uuid;store_credit uuid;
begin
 select * into s from public.shipments where id=p_shipment for update;
 if not found or s.status<>'pending' then raise exception 'Envio indisponível.';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.customer_id::text,0));
 if exists(select 1 from public.shipment_freight_usage u join public.charges c on c.id=u.charge_id where u.shipment_id=s.id and c.status='approved')
 or exists(select 1 from public.shipment_store_freight_usage u join public.store_orders o on o.id=u.order_id where u.shipment_id=s.id and o.payment_status='paid') then return;end if;
 select f.charge_id into credit from public.available_shipment_freight(s.customer_id,s.batch_date) f limit 1;
 if credit is not null then
  perform 1 from public.charges where id=credit and status='approved' for update;
  if not found then raise exception 'O pagamento do frete mudou. Atualize antes de emitir.';end if;
  insert into public.shipment_freight_usage(charge_id,shipment_id,customer_id) values(credit,s.id,s.customer_id) on conflict(charge_id) do update set shipment_id=excluded.shipment_id,created_at=now()
  where exists(select 1 from public.shipments old where old.id=shipment_freight_usage.shipment_id and old.status='cancelled');
 else
  select f.order_id into store_credit from public.available_store_freight(s.customer_id,s.batch_date) f limit 1;
  if store_credit is null then raise exception 'O frete de R$20 deste envio ainda não foi pago.';end if;
  perform 1 from public.store_orders where id=store_credit and payment_status='paid' and freight_amount>0 for update;
  if not found then raise exception 'O pagamento do frete mudou. Atualize antes de emitir.';end if;
  insert into public.shipment_store_freight_usage(order_id,shipment_id,customer_id) values(store_credit,s.id,s.customer_id) on conflict(order_id) do update set shipment_id=excluded.shipment_id
  where exists(select 1 from public.shipments old where old.id=shipment_store_freight_usage.shipment_id and old.status='cancelled');
 end if;
 if not found then raise exception 'O frete já foi utilizado em outro envio.';end if;
end $$;
revoke all on function public.claim_shipment_freight_before_prize(uuid) from public,anon,authenticated,service_role;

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
 if exists(select 1 from public.envelope_orders where shipment_id=s.id and kind='freight' and status='paid'
   and (shipping_date is null or shipping_date<=s.batch_date)) then return; end if;
 perform public.assert_shipment_freight_before_envelopes(s.id);
end; $$;
revoke all on function public.assert_shipment_freight(uuid) from public,anon,authenticated;
grant execute on function public.assert_shipment_freight(uuid) to service_role;

create or replace function public.assert_shipment_freight_before_prize(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype;
begin
 select * into s from public.shipments where id=p_shipment;
 if not exists(select 1 from public.shipment_freight_usage u join public.charges c on c.id=u.charge_id
   where u.shipment_id=p_shipment and c.status='approved' and c.freight_amount>0
   and (public.charge_freight_shipping_date(c.id) is null
     or public.charge_freight_shipping_date(c.id) <= s.batch_date))
 and not exists(select 1 from public.shipment_store_freight_usage u join public.store_orders o on o.id=u.order_id
   where u.shipment_id=p_shipment and o.payment_status='paid' and o.freight_amount>0
   and (o.shipping_date is null or o.shipping_date <= s.batch_date))
 then raise exception 'Confira o pagamento do frete antes de pagar esta etiqueta.';end if;
end $$;
revoke all on function public.assert_shipment_freight_before_prize(uuid) from public,anon,authenticated,service_role;

-- Estado de frete da fila para uma data: crédito futuro não libera a fila
-- de amanhã; crédito antigo acumulado continua liberando.
create or replace function public.shipping_freight_states(p_customers uuid[], p_day date)
returns table(customer_id uuid,status text) language sql stable security definer set search_path='' as $$
with
available_auction as materialized (
 select distinct c.customer_id from public.charges c
 where c.customer_id=any(p_customers) and c.status='approved' and c.freight_amount>0
 and not exists(select 1 from public.shipment_freight_usage u join public.shipments s on s.id=u.shipment_id where u.charge_id=c.id and s.status<>'cancelled')
 and (p_day is null or public.charge_freight_shipping_date(c.id) is null
   or public.charge_freight_shipping_date(c.id) <= p_day)
 and not (public.charge_freight_shipping_date(c.id) < p_day
   and public.earlier_freight_need(c.customer_id,p_day))
),
available_store as materialized (
 select distinct o.customer_id from public.store_orders o
 where o.customer_id=any(p_customers) and o.payment_status='paid' and o.freight_amount>0
 and not exists(select 1 from public.shipment_store_freight_usage u join public.shipments s on s.id=u.shipment_id where u.order_id=o.id and s.status<>'cancelled')
 and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 and not (o.shipping_date < p_day and public.earlier_freight_need(o.customer_id,p_day))
),
available_envelope as materialized (
 select distinct o.customer_id from public.envelope_orders o
 where o.customer_id=any(p_customers) and o.kind='freight' and o.status='paid'
 and (o.shipment_id is null
   or exists(select 1 from public.shipments s where s.id=o.shipment_id and s.status='cancelled'))
 and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 and not (o.shipping_date < p_day and public.earlier_freight_need(o.customer_id,p_day))
),
awaiting as materialized (
 select c.customer_id from public.charges c
  where c.customer_id=any(p_customers) and c.freight_amount>0 and c.status in('pending','in_process')
  and (p_day is null or public.charge_freight_shipping_date(c.id) is null
    or public.charge_freight_shipping_date(c.id) <= p_day)
 union
 select o.customer_id from public.store_orders o
  where o.customer_id=any(p_customers) and o.freight_amount>0
  and o.payment_status in('creating','pending','partially_refunded','payment_review')
  and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 union
 select o.customer_id from public.envelope_orders o
  where o.customer_id=any(p_customers) and o.kind='freight'
  and o.status in('creating','pending','review')
  and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
),
eligible as materialized (
 select distinct l.customer_id from public.lots l
 where l.customer_id=any(p_customers) and l.status in('pending_payment','paid')
 and (l.arremate_value>0 or l.voucher_amount>0)
 and (p_day is null or l.shipping_date is null or l.shipping_date <= p_day)
 and not exists(select 1 from public.lot_freight_waivers w where w.lot_id=l.id and w.customer_id=l.customer_id)
 and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id where sl.lot_id=l.id and s.status<>'cancelled')
),
allocated as materialized (
 select u.customer_id from public.shipment_freight_usage u
  join public.shipments s on s.id=u.shipment_id join public.charges c on c.id=u.charge_id
  where u.customer_id=any(p_customers) and s.status in('pending','released') and c.status='approved'
  and (p_day is null or s.batch_date <= p_day)
 union
 select u.customer_id from public.shipment_store_freight_usage u
  join public.shipments s on s.id=u.shipment_id join public.store_orders o on o.id=u.order_id
  where u.customer_id=any(p_customers) and s.status in('pending','released') and o.payment_status='paid'
  and (p_day is null or s.batch_date <= p_day)
 union
 select o.customer_id from public.envelope_orders o
  join public.shipments s on s.id=o.shipment_id
  where o.customer_id=any(p_customers) and o.kind='freight' and o.status='paid'
  and s.status in('pending','released')
  and (p_day is null or s.batch_date <= p_day)
)
select input.customer_id,case
 when aa.customer_id is not null or ast.customer_id is not null or ae.customer_id is not null then 'paid'
 when aw.customer_id is not null then 'awaiting'
 when e.customer_id is not null then 'due'
 when a.customer_id is not null then 'paid'
 else 'none' end::text status
from unnest(p_customers) input(customer_id)
left join available_auction aa using(customer_id)
left join available_store ast using(customer_id)
left join available_envelope ae using(customer_id)
left join awaiting aw using(customer_id)
left join eligible e using(customer_id)
left join allocated a using(customer_id);
$$;
revoke all on function public.shipping_freight_states(uuid[],date) from public,anon,authenticated;
grant execute on function public.shipping_freight_states(uuid[],date) to service_role;

create or replace function public.shipping_freight_states(p_customers uuid[])
returns table(customer_id uuid,status text) language sql stable security definer set search_path='' as $$
 select * from public.shipping_freight_states(p_customers, null::date);
$$;
revoke all on function public.shipping_freight_states(uuid[]) from public,anon,authenticated;
grant execute on function public.shipping_freight_states(uuid[]) to service_role;

-- Checkout da loja: crédito futuro não zera o frete do envio atual.
create or replace function public.store_freight_quote_for(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare code text;order_id uuid;
declare day date := public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date);
begin
 if exists(select 1 from public.available_shipment_freight(p_customer,day))
 or exists(select 1 from public.available_store_freight(p_customer,day))
 or exists(select 1 from public.available_envelope_freight(p_customer,day))
 then return jsonb_build_object('status','paid','amount',0);end if;
 select c.code into code from public.charges c where c.customer_id=p_customer and c.freight_amount>0
 and c.status in('pending','in_process')
 and (public.charge_freight_shipping_date(c.id) is null
   or public.charge_freight_shipping_date(c.id) <= day)
 order by c.created_at limit 1;
 if code is not null then return jsonb_build_object('status','awaiting','amount',0,'code',code,'source','auction');end if;
 select o.code,o.id into code,order_id from public.store_orders o where o.customer_id=p_customer and o.freight_amount>0
 and o.payment_status in('creating','pending','partially_refunded','payment_review')
 and (o.shipping_date is null or o.shipping_date <= day)
 order by o.created_at limit 1;
 if order_id is not null then return jsonb_build_object('status','awaiting','amount',0,'code',code,'source','store','storeOrderId',order_id);end if;
 select o.code,o.id into code,order_id from public.envelope_orders o where o.customer_id=p_customer
 and o.kind='freight' and o.status in('creating','pending','review')
 and (o.shipping_date is null or o.shipping_date <= day)
 order by o.created_at limit 1;
 if order_id is not null then return jsonb_build_object('status','awaiting','amount',0,'code',code,'source','envelope');end if;
 return jsonb_build_object('status','due','amount',20);
end $$;
revoke all on function public.store_freight_quote_for(uuid) from public,anon,authenticated;

-- Frete devido dos lotes: crédito/pendência de envio futuro não suprime
-- o frete do envio do lote mais antigo em aberto.
create or replace function public.get_due_freight_periods(p_customer uuid)
returns table(freight_period date, first_lot_id uuid, freight_amount numeric)
language plpgsql stable security definer set search_path='' as $$
declare lot public.lots%rowtype;
begin
 select l.* into lot from public.lots l
 where l.customer_id=p_customer and l.status in('pending_payment','paid')
 and (l.arremate_value>0 or l.voucher_amount>0)
 and not exists(select 1 from public.lot_freight_waivers w where w.lot_id=l.id and w.customer_id=l.customer_id)
 and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id
   where sl.lot_id=l.id and s.status<>'cancelled')
 order by l.created_at,l.id limit 1;
 if not found then return; end if;
 if exists(select 1 from public.available_shipment_freight(p_customer,lot.shipping_date))
 or exists(select 1 from public.available_store_freight(p_customer,lot.shipping_date))
 or exists(select 1 from public.available_envelope_freight(p_customer,lot.shipping_date))
 then return; end if;
 if exists(select 1 from public.charges c where c.customer_id=p_customer and c.freight_amount>0
   and c.status in('pending','in_process')
   and (lot.shipping_date is null or public.charge_freight_shipping_date(c.id) is null
     or public.charge_freight_shipping_date(c.id)=lot.shipping_date))
 or exists(select 1 from public.store_orders o where o.customer_id=p_customer and o.freight_amount>0
   and o.payment_status in('creating','pending','partially_refunded','payment_review')
   and (lot.shipping_date is null or o.shipping_date is null or o.shipping_date=lot.shipping_date))
 or exists(select 1 from public.envelope_orders o where o.customer_id=p_customer and o.kind='freight'
   and o.status in('creating','pending','review')
   and (lot.shipping_date is null or o.shipping_date is null or o.shipping_date=lot.shipping_date))
 then return; end if;
 return query select lot.auction_date-((extract(dow from lot.auction_date)::integer-2+7)%7),
   lot.id, 20::numeric;
end; $$;
revoke all on function public.get_due_freight_periods(uuid) from public,anon,authenticated;
grant execute on function public.get_due_freight_periods(uuid) to service_role;

create or replace function public.require_lot_period_freight()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.charge_id is null or new.charge_id is not distinct from old.charge_id then return new;end if;
 if new.arremate_value=0 and new.voucher_amount=0 then return new;end if;
 if exists(select 1 from public.lot_freight_waivers w where w.lot_id=new.id and w.customer_id=new.customer_id) then return new;end if;
 if not exists(select 1 from public.available_shipment_freight(new.customer_id,new.shipping_date))
 and not exists(select 1 from public.available_store_freight(new.customer_id,new.shipping_date))
 and not exists(select 1 from public.available_envelope_freight(new.customer_id,new.shipping_date))
 and not exists(select 1 from public.charge_freight_items where customer_id=new.customer_id and charge_id=new.charge_id and status in('pending','in_process','approved'))
 and not exists(select 1 from public.store_orders where customer_id=new.customer_id and freight_amount>0
   and payment_status in('creating','pending','partially_refunded','payment_review')
   and (new.shipping_date is null or shipping_date is null or shipping_date=new.shipping_date))
 and not exists(select 1 from public.envelope_orders where customer_id=new.customer_id and kind='freight'
   and status in('creating','pending','review')
   and (new.shipping_date is null or shipping_date is null or shipping_date=new.shipping_date))
 then raise exception 'O frete de R$20 do envio acumulado deve acompanhar o pagamento dos lotes.';end if;
 return new;
end $$;
revoke all on function public.require_lot_period_freight() from public,anon,authenticated,service_role;

-- Reparo guardado de 07/12/2026 (segunda): pedidos de pacotinhos criados
-- na segunda ainda com shipping_date=08/12 passam para 15/12, igual aos
-- itens logísticos. Pedido de frete, expirado/cancelado/estornado e
-- pedido já vinculado a envio ficam como estão. Idempotente.
update public.envelope_orders o
set shipping_date=date '2026-12-15'
where o.kind='pack'
  and o.status in('creating','pending','review','paid')
  and (o.created_at at time zone 'America/Sao_Paulo')::date=date '2026-12-07'
  and o.shipping_date=date '2026-12-08'
  and o.shipment_id is null;

commit;
