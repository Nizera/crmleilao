-- Frete único por envio (Daniel, 08/12/2026).
-- R$20 uma vez por cliente+data de envio, em qualquer modalidade
-- (leilão, loja, rifa, pacotinhos), embutido na primeira cobrança do
-- envio e discriminado. Prêmios de rifa a partir de 07/12/2026 geram
-- a obrigação (sem cobrar na cota); reposição/prêmio externo e prêmios
-- anteriores ao corte continuam por conta da empresa.
begin;

create table if not exists public.shipment_freight_obligations(
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id),
  shipping_date date not null,
  amount_cents integer not null default 2000 check(amount_cents=2000),
  status text not null default 'due'
    check(status in('due','reserved','paid','company','cancelled')),
  origin_modality text not null
    check(origin_modality in('auction','store','raffle','envelope','external','legacy')),
  reserved_modality text
    check(reserved_modality is null or reserved_modality in('auction','store','raffle','envelope','external')),
  paid_modality text
    check(paid_modality is null or paid_modality in('auction','store','raffle','envelope','external')),
  charge_id uuid references public.charges(id),
  store_order_id uuid references public.store_orders(id),
  envelope_order_id uuid references public.envelope_orders(id),
  reason text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists shipment_freight_obligations_active_uidx
  on public.shipment_freight_obligations(customer_id,shipping_date)
  where status in('due','reserved','paid','company');
create index if not exists shipment_freight_obligations_paid_idx
  on public.shipment_freight_obligations(paid_modality,paid_at)
  where status='paid';
alter table public.shipment_freight_obligations enable row level security;
revoke all on public.shipment_freight_obligations from public,anon,authenticated;
grant all on public.shipment_freight_obligations to service_role;

alter table public.envelope_orders
  add column if not exists freight_cents integer not null default 0
  check(freight_cents in(0,2000));

-- Backfill dos créditos existentes, sem cobrar ninguém duas vezes:
-- o primeiro crédito pago de cada cliente+data vira a obrigação paga.
insert into public.shipment_freight_obligations(
  customer_id,shipping_date,status,origin_modality,paid_modality,charge_id,paid_at)
select c.customer_id,public.charge_freight_shipping_date(c.id),'paid','auction','auction',c.id,c.paid_at
from public.charges c
where c.status='approved' and c.freight_amount>0
  and public.charge_freight_shipping_date(c.id) is not null
order by c.paid_at nulls last,c.created_at
on conflict(customer_id,shipping_date) where status in('due','reserved','paid','company')
do nothing;

insert into public.shipment_freight_obligations(
  customer_id,shipping_date,status,origin_modality,paid_modality,store_order_id,paid_at)
select o.customer_id,o.shipping_date,'paid','store','store',o.id,o.paid_at
from public.store_orders o
where o.payment_status='paid' and o.freight_amount>0 and o.shipping_date is not null
order by o.paid_at nulls last,o.created_at
on conflict(customer_id,shipping_date) where status in('due','reserved','paid','company')
do nothing;

insert into public.shipment_freight_obligations(
  customer_id,shipping_date,status,origin_modality,paid_modality,envelope_order_id,paid_at)
select o.customer_id,o.shipping_date,'paid','envelope','envelope',o.id,o.paid_at
from public.envelope_orders o
where o.kind='freight' and o.status='paid' and o.shipping_date is not null
order by o.paid_at nulls last,o.created_at
on conflict(customer_id,shipping_date) where status in('due','reserved','paid','company')
do nothing;

-- Obrigações de prêmios de rifa já conquistados desde o corte.
insert into public.shipment_freight_obligations(
  customer_id,shipping_date,status,origin_modality)
select distinct p.customer_id,p.shipping_date,'due','raffle'
from public.logistics_pending p
where p.source_kind='raffle' and p.cancelled_at is null
  and p.shipping_date is not null
  and (p.created_at at time zone 'America/Sao_Paulo')::date>=date '2026-12-07'
on conflict(customer_id,shipping_date) where status in('due','reserved','paid','company')
do nothing;

create or replace function public.freight_obligation_ensure(
  p_customer uuid,p_day date,p_origin text) returns uuid
language plpgsql security definer set search_path='' as $$
declare oid uuid;
begin
  if p_customer is null or p_day is null then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  select id into oid from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company');
  if found then return oid; end if;
  insert into public.shipment_freight_obligations(customer_id,shipping_date,origin_modality)
  values(p_customer,p_day,p_origin) returning id into oid;
  return oid;
end $$;
revoke all on function public.freight_obligation_ensure(uuid,date,text) from public,anon,authenticated;
grant execute on function public.freight_obligation_ensure(uuid,date,text) to service_role;

-- Reserva expirada/cancelada volta a ficar devida para o próximo checkout.
create or replace function public.freight_obligation_sync(p_customer uuid,p_day date)
returns void language plpgsql security definer set search_path='' as $$
begin
  update public.shipment_freight_obligations o
     set status='due',reserved_modality=null,charge_id=null,
         store_order_id=null,envelope_order_id=null,updated_at=now()
   where o.customer_id=p_customer and o.shipping_date=p_day and o.status='reserved'
     and (
       (o.charge_id is not null and not exists(select 1 from public.charges c
          where c.id=o.charge_id and c.status in('pending','in_process','approved')))
       or (o.store_order_id is not null and not exists(select 1 from public.store_orders s
          where s.id=o.store_order_id and s.payment_status in('creating','pending','partially_refunded','payment_review','paid')))
       or (o.envelope_order_id is not null and not exists(select 1 from public.envelope_orders e
          where e.id=o.envelope_order_id and e.status in('creating','pending','review','paid')))
     );
end $$;
revoke all on function public.freight_obligation_sync(uuid,date) from public,anon,authenticated;
grant execute on function public.freight_obligation_sync(uuid,date) to service_role;

-- Quote única: paga/empresa/reservada em Pix pendente não cobra de novo.
create or replace function public.freight_unified_quote(p_customer uuid,p_day date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype;
begin
  perform public.freight_obligation_sync(p_customer,p_day);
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
end $$;
revoke all on function public.freight_unified_quote(uuid,date) from public,anon,authenticated;
grant execute on function public.freight_unified_quote(uuid,date) to service_role;

-- Reserva para um checkout concreto. Retorna centavos a embutir (0 ou 2000).
create or replace function public.freight_obligation_reserve(
  p_customer uuid,p_day date,p_modality text,
  p_charge uuid default null,p_store uuid default null,p_envelope uuid default null)
returns integer language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; q jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company') for update;
  -- O próprio checkout que está reservando já aparece como Pix pendente
  -- nas tabelas legadas; obrigação devida reserva mesmo assim.
  if found and o.status='due' then
    update public.shipment_freight_obligations
       set status='reserved',reserved_modality=p_modality,
           charge_id=p_charge,store_order_id=p_store,envelope_order_id=p_envelope,
           updated_at=now()
     where id=o.id;
    return 2000;
  end if;
  q:=public.freight_unified_quote(p_customer,p_day);
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company') for update;
  if found and o.status='reserved'
     and ((p_charge is not null and o.charge_id=p_charge)
       or (p_store is not null and o.store_order_id=p_store)
       or (p_envelope is not null and o.envelope_order_id=p_envelope))
  then return 2000; end if;
  if q->>'status'='reserved' and not found and (
       (p_charge is not null and exists(select 1 from public.charges
          where id=p_charge and freight_amount>0))
    or (p_store is not null and exists(select 1 from public.store_orders
          where id=p_store and freight_amount>0))
    or (p_envelope is not null and exists(select 1 from public.envelope_orders
          where id=p_envelope and (kind='freight' or freight_cents>0))))
  then
    insert into public.shipment_freight_obligations(
      customer_id,shipping_date,status,origin_modality,reserved_modality,
      charge_id,store_order_id,envelope_order_id)
    values(p_customer,p_day,'reserved',p_modality,p_modality,p_charge,p_store,p_envelope);
    return 2000;
  end if;
  if q->>'status'<>'due' then return 0; end if;
  if not found then
    insert into public.shipment_freight_obligations(
      customer_id,shipping_date,status,origin_modality,reserved_modality,
      charge_id,store_order_id,envelope_order_id)
    values(p_customer,p_day,'reserved',p_modality,p_modality,p_charge,p_store,p_envelope);
  else
    update public.shipment_freight_obligations
       set status='reserved',reserved_modality=p_modality,
           charge_id=p_charge,store_order_id=p_store,envelope_order_id=p_envelope,
           updated_at=now()
     where id=o.id;
  end if;
  return 2000;
end $$;
revoke all on function public.freight_obligation_reserve(uuid,date,text,uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.freight_obligation_reserve(uuid,date,text,uuid,uuid,uuid)
  to service_role;

-- Sincroniza pagamento/reserva a partir das tabelas de cada modalidade.
create or replace function public.sync_freight_obligation_from_charge()
returns trigger language plpgsql security definer set search_path='' as $$
declare day date; modality text;
begin
  if coalesce(new.freight_amount,0)<=0 then return new; end if;
  day:=public.charge_freight_shipping_date(new.id);
  if day is null then return new; end if;
  select case when origin_modality='raffle' then 'raffle' else 'auction' end
    into modality from public.shipment_freight_obligations
   where customer_id=new.customer_id and shipping_date=day
     and status in('due','reserved','paid','company');
  modality:=coalesce(modality,'auction');
  if new.status='approved' then
    perform public.freight_obligation_ensure(new.customer_id,day,modality);
    update public.shipment_freight_obligations
       set status='paid',paid_modality=coalesce(reserved_modality,modality),
           charge_id=new.id,paid_at=coalesce(new.paid_at,now()),updated_at=now()
     where customer_id=new.customer_id and shipping_date=day
       and status in('due','reserved','paid');
  elsif new.status in('pending','in_process') then
    perform public.freight_obligation_reserve(new.customer_id,day,modality,new.id,null,null);
  else
    update public.shipment_freight_obligations
       set status='due',reserved_modality=null,charge_id=null,updated_at=now()
     where charge_id=new.id and status='reserved';
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_charge() from public,anon,authenticated,service_role;
drop trigger if exists sync_freight_obligation_charge on public.charges;
create trigger sync_freight_obligation_charge
  after insert or update of status,freight_amount,freight_period on public.charges
  for each row execute function public.sync_freight_obligation_from_charge();

create or replace function public.sync_freight_obligation_from_store()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if coalesce(new.freight_amount,0)<=0 or new.shipping_date is null then return new; end if;
  if new.payment_status='paid' then
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'store');
    update public.shipment_freight_obligations
       set status='paid',paid_modality='store',store_order_id=new.id,
           paid_at=coalesce(new.paid_at,now()),updated_at=now()
     where customer_id=new.customer_id and shipping_date=new.shipping_date
       and status in('due','reserved','paid');
  elsif new.payment_status in('creating','pending','partially_refunded','payment_review') then
    perform public.freight_obligation_reserve(new.customer_id,new.shipping_date,'store',null,new.id,null);
  else
    update public.shipment_freight_obligations
       set status='due',reserved_modality=null,store_order_id=null,updated_at=now()
     where store_order_id=new.id and status='reserved';
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_store() from public,anon,authenticated,service_role;
drop trigger if exists sync_freight_obligation_store on public.store_orders;
create trigger sync_freight_obligation_store
  after insert or update of payment_status,freight_amount,shipping_date on public.store_orders
  for each row execute function public.sync_freight_obligation_from_store();

create or replace function public.sync_freight_obligation_from_envelope()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not (new.kind='freight' or coalesce(new.freight_cents,0)>0)
     or new.shipping_date is null then return new; end if;
  if new.status='paid' then
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'envelope');
    update public.shipment_freight_obligations
       set status='paid',paid_modality='envelope',envelope_order_id=new.id,
           paid_at=coalesce(new.paid_at,now()),updated_at=now()
     where customer_id=new.customer_id and shipping_date=new.shipping_date
       and status in('due','reserved','paid');
  elsif new.status in('creating','pending','review') then
    perform public.freight_obligation_reserve(new.customer_id,new.shipping_date,'envelope',null,null,new.id);
  else
    update public.shipment_freight_obligations
       set status='due',reserved_modality=null,envelope_order_id=null,updated_at=now()
     where envelope_order_id=new.id and status='reserved';
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_envelope() from public,anon,authenticated,service_role;
drop trigger if exists sync_freight_obligation_envelope on public.envelope_orders;
create trigger sync_freight_obligation_envelope
  after insert or update of status,freight_cents,shipping_date,kind on public.envelope_orders
  for each row execute function public.sync_freight_obligation_from_envelope();

-- Prêmio de rifa pós-corte gera a obrigação; adiamento move a obrigação.
create or replace function public.ensure_raffle_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.source_kind<>'raffle' or new.cancelled_at is not null
     or new.shipping_date is null
     or (new.created_at at time zone 'America/Sao_Paulo')::date<date '2026-12-07'
  then return new; end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    -- Se já há obrigação na nova data, a antiga devida é cancelada;
    -- senão a obrigação (devida ou paga) acompanha o item adiado.
    if exists(select 1 from public.shipment_freight_obligations
       where customer_id=new.customer_id and shipping_date=new.shipping_date
         and status in('due','reserved','paid','company')) then
      update public.shipment_freight_obligations set status='cancelled',updated_at=now()
       where customer_id=new.customer_id and shipping_date=old.shipping_date
         and origin_modality='raffle' and status='due';
    else
      update public.shipment_freight_obligations
         set shipping_date=new.shipping_date,updated_at=now()
       where customer_id=new.customer_id and shipping_date=old.shipping_date
         and status in('due','paid','company');
    end if;
  end if;
  perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'raffle');
  return new;
end $$;
revoke all on function public.ensure_raffle_freight_obligation() from public,anon,authenticated,service_role;
drop trigger if exists ensure_raffle_freight_obligation on public.logistics_pending;
create trigger ensure_raffle_freight_obligation
  after insert or update of shipping_date,cancelled_at on public.logistics_pending
  for each row execute function public.ensure_raffle_freight_obligation();

-- Pacotinhos: prêmio de rifa não torna mais o frete "included".
create or replace function public.envelope_freight_quote(p_customer uuid,p_day date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare q jsonb; existing public.envelope_orders%rowtype;
begin
  q:=public.freight_unified_quote(p_customer,p_day);
  if q->>'status'='paid' then
    return jsonb_build_object('status','paid','amount_cents',0,'shipping_date',p_day);
  end if;
  if q->>'status'='company' then
    return jsonb_build_object('status','included','amount_cents',0,'shipping_date',p_day);
  end if;
  if q->>'status'='reserved' then
    select * into existing from public.envelope_orders
     where customer_id=p_customer and kind='freight'
       and status in('creating','pending','review') and shipping_date=p_day
     order by created_at limit 1;
    if found then
      return jsonb_build_object('status','awaiting','amount_cents',2000,
        'order_id',existing.id,'shipping_date',p_day);
    end if;
    return jsonb_build_object('status','existing','amount_cents',0,'shipping_date',p_day);
  end if;
  return jsonb_build_object('status','due','amount_cents',2000,'shipping_date',p_day);
end $$;
revoke all on function public.envelope_freight_quote(uuid,date) from public,anon,authenticated;
grant execute on function public.envelope_freight_quote(uuid,date) to service_role;

-- Loja: mesma quote única para a data do envio da compra.
create or replace function public.store_freight_quote_for(p_customer uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare q jsonb;
declare day date := public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date);
begin
  q:=public.freight_unified_quote(p_customer,day);
  if q->>'status' in('paid','company') then
    return jsonb_build_object('status','paid','amount',0);
  end if;
  if q->>'status'='reserved' then
    return jsonb_build_object('status','awaiting','amount',0,'source','unified');
  end if;
  return jsonb_build_object('status','due','amount',20);
end $$;
revoke all on function public.store_freight_quote_for(uuid) from public,anon,authenticated;

-- Leilão/rifa: frete devido do envio mais antigo em aberto. Sem lote,
-- obrigação de rifa devida gera Pix avulso pela cobrança existente.
create or replace function public.get_due_freight_periods(p_customer uuid)
returns table(freight_period date, first_lot_id uuid, freight_amount numeric)
language plpgsql security definer set search_path='' as $$
declare lot public.lots%rowtype; ob public.shipment_freight_obligations%rowtype; q jsonb;
begin
  select l.* into lot from public.lots l
   where l.customer_id=p_customer and l.status in('pending_payment','paid')
     and (l.arremate_value>0 or l.voucher_amount>0)
     and not exists(select 1 from public.lot_freight_waivers w
       where w.lot_id=l.id and w.customer_id=l.customer_id)
     and not exists(select 1 from public.shipment_lots sl
       join public.shipments s on s.id=sl.shipment_id
       where sl.lot_id=l.id and s.status<>'cancelled')
   order by l.created_at,l.id limit 1;
  if found and lot.shipping_date is not null then
    q:=public.freight_unified_quote(p_customer,lot.shipping_date);
    if q->>'status'='due' then
      return query select lot.shipping_date-7,lot.id,20::numeric;
    end if;
    return;
  end if;
  select o.* into ob from public.shipment_freight_obligations o
   where o.customer_id=p_customer and o.origin_modality='raffle'
     and o.status='due'
   order by o.shipping_date,o.created_at limit 1;
  if found then
    q:=public.freight_unified_quote(p_customer,ob.shipping_date);
    if q->>'status'='due' then
      return query select ob.shipping_date-7,null::uuid,20::numeric;
    end if;
  end if;
  return;
end $$;
revoke all on function public.get_due_freight_periods(uuid) from public,anon,authenticated;
grant execute on function public.get_due_freight_periods(uuid) to service_role;

create or replace function public.reserve_charge_freights(p_charge uuid,p_lots uuid[])
returns numeric language plpgsql security definer set search_path='' as $$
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
    total:=20;
  end loop;
  update public.charges set freight_amount=total,
    freight_period=(select min(freight_period) from public.charge_freight_items where charge_id=c.id),
    amount=coalesce((select sum(arremate_value) from public.lots where id=any(p_lots)),0)+total
   where id=c.id;
  return total;
end $$;
revoke all on function public.reserve_charge_freights(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.reserve_charge_freights(uuid,uuid[]) to service_role;

-- Pacotinhos: frete embutido no checkout do pacote quando devido.
create or replace function public.create_envelope_order(
  p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text default 'pack')
returns uuid language plpgsql security definer set search_path='' as $$
declare cfg public.envelope_catalog%rowtype; oid uuid; day date; quote jsonb;
declare fees numeric; candidate date; freight_cents integer:=0;
begin
  if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false)
  then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  select id into oid from public.envelope_orders
   where customer_id=p_customer and request_key=p_request;
  if found then return oid; end if;
  if p_kind='pack' and not coalesce((public.envelope_customer_access(p_customer)->>'sales_enabled')::boolean,false)
  then raise exception 'Pacotinhos temporariamente indisponíveis.'; end if;
  if p_kind not in('pack','freight') or p_quantity not between 1 and 10
  then raise exception 'Confira o pacote e a quantidade.'; end if;
  day:=public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date);
  select fee_percent into fees from public.envelope_settings where id=true;
  if p_kind='freight' then
    if not exists(select 1 from public.envelope_units u
      join public.envelope_orders o on o.id=u.order_id
      where u.customer_id=p_customer and o.status='paid' and
        (u.logistics_id is null or exists(select 1 from public.logistics_pending p
          where p.id=u.logistics_id and p.shipment_id is null and p.cancelled_at is null)))
    then raise exception 'Não há pacotinhos aguardando envio.'; end if;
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
    if quote->>'status'<>'due'
    then raise exception 'O frete já está pago ou incluído no seu envio. Atualize a tela.'; end if;
    insert into public.envelope_orders(
      customer_id,request_key,kind,quantity,snapshot,amount_cents,fee_percent,shipping_date,freight_cents)
    values(p_customer,p_request,'freight',1,'{}',2000,fees,day,2000)
    returning id into oid;
  else
    select * into cfg from public.envelope_catalog where id=p_catalog and active for share;
    if not found then raise exception 'Pacotinho indisponível.'; end if;
    quote:=public.freight_unified_quote(p_customer,day);
    if quote->>'status'='due' then freight_cents:=2000; end if;
    insert into public.envelope_orders(
      customer_id,request_key,kind,catalog_id,quantity,snapshot,amount_cents,fee_percent,shipping_date,freight_cents)
    values(p_customer,p_request,'pack',cfg.id,p_quantity,to_jsonb(cfg),
      cfg.price_cents*p_quantity+freight_cents,fees,day,freight_cents)
    returning id into oid;
  end if;
  insert into public.envelope_events(order_id,event) values(oid,'created');
  return oid;
end $$;
revoke all on function public.create_envelope_order(uuid,uuid,text,integer,text)
  from public,anon,authenticated;
grant execute on function public.create_envelope_order(uuid,uuid,text,integer,text)
  to service_role;

-- Empresa só para reposição, prêmio externo e prêmio pré-corte.
alter function public.is_company_prize_package(uuid)
  rename to is_company_prize_package_before_unified;
revoke all on function public.is_company_prize_package_before_unified(uuid)
  from public,anon,authenticated,service_role;
create function public.is_company_prize_package(p_shipment uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_company_prize_package_before_unified(p_shipment)
  and not exists(
    select 1 from public.shipments s
    join public.logistics_pending p on p.customer_id=s.customer_id
    where s.id=p_shipment and p.source_kind='raffle' and p.cancelled_at is null
      and (p.created_at at time zone 'America/Sao_Paulo')::date>=date '2026-12-07'
      and (p.shipment_id=s.id
        or (s.content_snapshot is null and p.shipment_id is null
            and p.shipping_date<=s.batch_date)));
$$;
revoke all on function public.is_company_prize_package(uuid) from public,anon,authenticated;
grant execute on function public.is_company_prize_package(uuid) to service_role;

alter function public.is_company_envelope_package(uuid)
  rename to is_company_envelope_package_before_unified;
revoke all on function public.is_company_envelope_package_before_unified(uuid)
  from public,anon,authenticated,service_role;
create function public.is_company_envelope_package(p_shipment uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_company_envelope_package_before_unified(p_shipment)
  and not exists(
    select 1 from public.shipments s
    join public.logistics_pending p on p.customer_id=s.customer_id
    where s.id=p_shipment and p.source_kind='raffle' and p.cancelled_at is null
      and (p.created_at at time zone 'America/Sao_Paulo')::date>=date '2026-12-07'
      and (p.shipment_id=s.id
        or (s.content_snapshot is null and p.shipment_id is null
            and p.shipping_date<=s.batch_date)));
$$;
revoke all on function public.is_company_envelope_package(uuid) from public,anon,authenticated;
grant execute on function public.is_company_envelope_package(uuid) to service_role;

-- Emissão: obrigação paga/empresa libera; devida/reservada bloqueia
-- (rifa sozinha sem pagar não emite), delegando o resto à cadeia atual.
alter function public.claim_shipment_freight(uuid)
  rename to claim_shipment_freight_before_unified;
revoke all on function public.claim_shipment_freight_before_unified(uuid)
  from public,anon,authenticated,service_role;
create function public.claim_shipment_freight(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; q jsonb;
begin
  select * into s from public.shipments where id=p_shipment for update;
  if not found or s.status<>'pending' then raise exception 'Envio indisponível.'; end if;
  q:=public.freight_unified_quote(s.customer_id,s.batch_date);
  if q->>'status'='paid' then
    update public.shipments set freight_payer='customer' where id=s.id; return;
  end if;
  if q->>'status'='company' then
    update public.shipments set freight_payer='company' where id=s.id; return;
  end if;
  perform public.claim_shipment_freight_before_unified(s.id);
end $$;
revoke all on function public.claim_shipment_freight(uuid) from public,anon,authenticated;
grant execute on function public.claim_shipment_freight(uuid) to service_role;

alter function public.assert_shipment_freight(uuid)
  rename to assert_shipment_freight_before_unified;
revoke all on function public.assert_shipment_freight_before_unified(uuid)
  from public,anon,authenticated,service_role;
create function public.assert_shipment_freight(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; q jsonb;
begin
  select * into s from public.shipments where id=p_shipment;
  if not found then raise exception 'Envio indisponível.'; end if;
  q:=public.freight_unified_quote(s.customer_id,s.batch_date);
  if q->>'status' in('paid','company') then return; end if;
  perform public.assert_shipment_freight_before_unified(p_shipment);
end $$;
revoke all on function public.assert_shipment_freight(uuid) from public,anon,authenticated;
grant execute on function public.assert_shipment_freight(uuid) to service_role;

alter function public.assert_customer_shipping_ready_for_date(uuid,date)
  rename to assert_customer_shipping_ready_for_date_before_unified;
revoke all on function public.assert_customer_shipping_ready_for_date_before_unified(uuid,date)
  from public,anon,authenticated,service_role;
create function public.assert_customer_shipping_ready_for_date(p_customer uuid,p_day date)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.assert_customer_shipping_ready_for_date_before_unified(p_customer,p_day);
  if exists(select 1 from public.shipment_freight_obligations
     where customer_id=p_customer and shipping_date=p_day
       and status in('due','reserved'))
  then raise exception 'Não é possível emitir: há frete pendente para este envio.'; end if;
end $$;
revoke all on function public.assert_customer_shipping_ready_for_date(uuid,date)
  from public,anon,authenticated;
grant execute on function public.assert_customer_shipping_ready_for_date(uuid,date)
  to service_role;

-- Fila de envios enxerga a obrigação (rifa devida não aparece como none).
alter function public.shipping_freight_states(uuid[],date)
  rename to shipping_freight_states_before_unified;
revoke all on function public.shipping_freight_states_before_unified(uuid[],date)
  from public,anon,authenticated,service_role;
create function public.shipping_freight_states(p_customers uuid[],p_day date)
returns table(customer_id uuid,status text)
language sql stable security definer set search_path='' as $$
  select base.customer_id,
    case
      when o.status in('paid','company') then 'paid'
      when o.status='reserved' then 'awaiting'
      when o.status='due' then 'due'
      else base.status end
  from public.shipping_freight_states_before_unified(p_customers,p_day) base
  left join public.shipment_freight_obligations o
    on o.customer_id=base.customer_id and o.shipping_date=p_day
   and o.status in('due','reserved','paid','company');
$$;
revoke all on function public.shipping_freight_states(uuid[],date)
  from public,anon,authenticated;
grant execute on function public.shipping_freight_states(uuid[],date) to service_role;

-- Pago por fora marca a obrigação como paga (modalidade external).
alter function public.record_external_freight_payment(uuid,date,text)
  rename to record_external_freight_payment_before_unified;
revoke all on function public.record_external_freight_payment_before_unified(uuid,date,text)
  from public,anon,authenticated,service_role;
create function public.record_external_freight_payment(
  p_customer uuid,p_day date,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare receipt uuid;
begin
  receipt:=public.record_external_freight_payment_before_unified(p_customer,p_day,p_reason);
  perform public.freight_obligation_ensure(p_customer,p_day,'external');
  update public.shipment_freight_obligations
     set status='paid',paid_modality='external',charge_id=receipt,
         reason=p_reason,paid_at=coalesce(paid_at,now()),updated_at=now()
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid');
  return receipt;
end $$;
revoke all on function public.record_external_freight_payment(uuid,date,text)
  from public,anon,authenticated;
grant execute on function public.record_external_freight_payment(uuid,date,text)
  to service_role;

-- Dashboard pacotinhos: frete embutido no pacote sai do bruto e entra
-- no frete líquido (só onde foi pago, sem dupla contagem).
create or replace function public.envelope_dashboard_window(p_from timestamptz,p_to timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents-freight_cents) filter(where kind='pack' and paid_at is not null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null),0),
 'freight_cents',coalesce(sum(amount_cents-fee_cents-refunded_cents) filter(where kind='freight' and paid_at is not null and status in('paid','refunded')),0)
   + coalesce(sum(freight_cents) filter(where kind='pack' and paid_at is not null and status in('paid','refunded')),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid'),0),
 'orders',count(*) filter(where kind='pack' and status='paid'),
 'review_cents',coalesce(sum(amount_cents-freight_cents) filter(where kind='pack' and status='review' and paid_at is not null),0),
 'opened',(select count(*) from public.envelope_units where opened_at>=p_from and opened_at<p_to),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select rarity,count(*) quantity from public.envelope_units where opened_at>=p_from and opened_at<p_to group by rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from and coalesce(paid_at,created_at)<p_to;
$$;
revoke all on function public.envelope_dashboard_window(timestamptz,timestamptz)
  from public,anon,authenticated;
grant execute on function public.envelope_dashboard_window(timestamptz,timestamptz)
  to service_role;

-- Dashboard rifa: frete líquido pago PELA rifa no período.
create or replace function public.raffle_freight_dashboard(p_from timestamptz,p_to timestamptz)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'freight_cents',coalesce(sum(amount_cents),0),
    'freight_count',count(*))
  from public.shipment_freight_obligations
  where status='paid' and paid_modality='raffle'
    and paid_at>=p_from and paid_at<p_to;
$$;
revoke all on function public.raffle_freight_dashboard(timestamptz,timestamptz)
  from public,anon,authenticated;
grant execute on function public.raffle_freight_dashboard(timestamptz,timestamptz)
  to service_role;

commit;
