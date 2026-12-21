-- Criticos de frete 21/12/2026 (auditoria geral, caso Jean/envio 22/12).
-- 1) Etiqueta liberada (released/pending) ja consome o credito: available_*
--    bloqueia reuso em data posterior com qualquer shipment nao cancelado
--    na data do credito (antes so postado/entregue).
-- 2) claim_shipment_freight grava o consumo de verdade (usage charge/store,
--    envelope_orders.shipment_id e marcador na obrigacao) em vez de retornar
--    cedo quando a cotacao diz pago/empresa. Backfill do que ja foi emitido
--    (15/12 e 22/12 incluidos) a partir da obrigacao paga da data do envio.
-- 3) freight_unified_quote nao diz "pago" solto: credito legado legitimo e
--    materializado como obrigacao paga amarrada a fonte exata; sem fonte
--    amarrava, a cotacao volta a ser devida.
-- 4) Overloads: sai postpone_report_items de 5 args (ambiguo com o de 6 com
--    default), available_*(uuid) de 1 arg sem recorte de data e os
--    get_due_freight_periods_before_* legados que os chamavam.
-- 5) shipping_freight_states_before_unified para de duplicar a logica de
--    credito disponivel e passa a usar available_* vigentes.

-- Marcador de consumo na obrigacao.
alter table public.shipment_freight_obligations
  add column if not exists consumed_shipment_id uuid
    references public.shipments(id),
  add column if not exists consumed_at timestamptz;
create index if not exists shipment_freight_obligations_consumed_idx
  on public.shipment_freight_obligations(consumed_shipment_id)
  where consumed_shipment_id is not null;

-- 1) available_*: shipment nao cancelado na data do credito consome.
create or replace function public.available_shipment_freight(p_customer uuid, p_day date)
returns table(charge_id uuid) language sql stable security definer set search_path='' as $$
 select c.id from public.charges c
 where c.customer_id=p_customer and c.status='approved' and c.freight_amount>0
 and not exists(select 1 from public.shipment_freight_usage u
   join public.shipments s on s.id=u.shipment_id
   where u.charge_id=c.id and s.status<>'cancelled')
 and not exists(select 1 from public.shipment_freight_obligations o
   join public.shipments s on s.id=o.consumed_shipment_id
   where o.charge_id=c.id and s.status<>'cancelled')
 and not exists(select 1 from public.shipments s
   where s.customer_id=p_customer
     and s.batch_date=public.charge_freight_shipping_date(c.id)
     and s.batch_date < p_day
     and s.status<>'cancelled')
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
 and not exists(select 1 from public.shipment_freight_obligations ob
   join public.shipments s on s.id=ob.consumed_shipment_id
   where ob.store_order_id=o.id and s.status<>'cancelled')
 and not exists(select 1 from public.shipments s
   where s.customer_id=p_customer and s.batch_date=o.shipping_date
     and s.batch_date < p_day
     and s.status<>'cancelled')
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
 and not exists(select 1 from public.shipment_freight_obligations ob
   join public.shipments s on s.id=ob.consumed_shipment_id
   where ob.envelope_order_id=o.id and s.status<>'cancelled')
 and not exists(select 1 from public.shipments s
   where s.customer_id=p_customer and s.batch_date=o.shipping_date
     and s.batch_date < p_day
     and s.status<>'cancelled')
 and (p_day is null or o.shipping_date is null or o.shipping_date <= p_day)
 and not (o.shipping_date < p_day and public.earlier_freight_need(p_customer,p_day))
 order by o.created_at,o.id;
$$;
revoke all on function public.available_envelope_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_envelope_freight(uuid,date) to service_role;

-- deferred: credito ja consumido por shipment ativo nao transfere.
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

-- 2) Registro de consumo a partir da obrigacao paga/empresa da data.
create or replace function public.record_freight_consumption(p_shipment uuid)
returns boolean
language plpgsql security definer set search_path='' as $$
declare
  s public.shipments%rowtype;
  o public.shipment_freight_obligations%rowtype;
begin
  select * into s from public.shipments where id=p_shipment;
  if not found or s.status='cancelled' then return false; end if;
  select * into o from public.shipment_freight_obligations
   where customer_id=s.customer_id and shipping_date=s.batch_date
     and status in('paid','company')
   for update;
  if not found then return false; end if;

  if o.charge_id is not null then
    insert into public.shipment_freight_usage(charge_id,shipment_id,customer_id)
    values(o.charge_id,s.id,s.customer_id)
    on conflict(charge_id) do update
      set shipment_id=excluded.shipment_id,created_at=now()
      where exists(select 1 from public.shipments old
                    where old.id=shipment_freight_usage.shipment_id
                      and old.status='cancelled');
    if not exists(select 1 from public.shipment_freight_usage
                   where charge_id=o.charge_id and shipment_id=s.id) then
      raise exception 'Credito de frete ja consumido por outro envio ativo.';
    end if;
  elsif o.store_order_id is not null then
    insert into public.shipment_store_freight_usage(order_id,shipment_id,customer_id)
    values(o.store_order_id,s.id,s.customer_id)
    on conflict(order_id) do update
      set shipment_id=excluded.shipment_id
      where exists(select 1 from public.shipments old
                    where old.id=shipment_store_freight_usage.shipment_id
                      and old.status='cancelled');
    if not exists(select 1 from public.shipment_store_freight_usage
                   where order_id=o.store_order_id and shipment_id=s.id) then
      raise exception 'Credito de frete ja consumido por outro envio ativo.';
    end if;
  elsif o.envelope_order_id is not null then
    update public.envelope_orders e set shipment_id=s.id
     where e.id=o.envelope_order_id
       and (e.shipment_id is null or e.shipment_id=s.id
            or exists(select 1 from public.shipments old
                       where old.id=e.shipment_id and old.status='cancelled'));
    if not exists(select 1 from public.envelope_orders
                   where id=o.envelope_order_id and shipment_id=s.id) then
      raise exception 'Credito de frete ja consumido por outro envio ativo.';
    end if;
  elsif o.status='paid' then
    -- Pago sem fonte amarrada: quem sabe consumir o legado e a cadeia antiga.
    return false;
  end if;

  update public.shipment_freight_obligations
     set consumed_shipment_id=s.id,
         consumed_at=coalesce(consumed_at,now()),
         updated_at=now()
   where id=o.id;
  return true;
end $$;
revoke all on function public.record_freight_consumption(uuid)
  from public,anon,authenticated;
grant execute on function public.record_freight_consumption(uuid) to service_role;

-- Claim: pago/empresa consome de verdade; legado sem obrigacao delega.
create or replace function public.claim_shipment_freight(p_shipment uuid)
returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; q jsonb;
begin
  select * into s from public.shipments where id=p_shipment for update;
  if not found or s.status='cancelled' then
    raise exception 'Envio indisponível.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(s.customer_id::text,0));
  q:=public.freight_unified_quote(s.customer_id,s.batch_date);
  if q->>'status'='paid' then
    if public.record_freight_consumption(s.id) then
      update public.shipments set freight_payer='customer' where id=s.id;
      return;
    end if;
    if s.status<>'pending' then
      raise exception 'Envio indisponível.';
    end if;
    perform public.claim_shipment_freight_before_unified(s.id);
    return;
  end if;
  if q->>'status'='company' then
    perform public.record_freight_consumption(s.id);
    update public.shipments set freight_payer='company' where id=s.id;
    return;
  end if;
  if s.status<>'pending' then
    raise exception 'Envio indisponível.';
  end if;
  perform public.claim_shipment_freight_before_unified(s.id);
end $$;
revoke all on function public.claim_shipment_freight(uuid)
  from public,anon,authenticated;
grant execute on function public.claim_shipment_freight(uuid) to service_role;

-- Cancelar a etiqueta libera o marcador de consumo.
create or replace function public.release_freight_consumption_on_cancel()
returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='cancelled' and old.status is distinct from 'cancelled' then
    update public.shipment_freight_obligations
       set consumed_shipment_id=null,consumed_at=null,updated_at=now()
     where consumed_shipment_id=new.id;
  end if;
  return new;
end $$;
revoke all on function public.release_freight_consumption_on_cancel()
  from public,anon,authenticated,service_role;
drop trigger if exists zz_release_freight_consumption on public.shipments;
create trigger zz_release_freight_consumption
  after update of status on public.shipments
  for each row execute function public.release_freight_consumption_on_cancel();

-- 3) Materializacao de credito legado legitimo na cotacao.
create or replace function public.freight_materialize_legacy_credit(
  p_customer uuid,p_day date)
returns boolean
language plpgsql security definer set search_path='' as $$
declare
  v_charge uuid; v_store uuid; v_envelope uuid;
  v_modality text; v_paid_at timestamptz;
begin
  if p_customer is null or p_day is null then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_customer::text,0));
  if exists(select 1 from public.shipment_freight_obligations
             where customer_id=p_customer and shipping_date=p_day
               and status in('paid','company','reserved')) then
    return true;
  end if;

  select f.charge_id into v_charge
    from public.available_shipment_freight(p_customer,p_day) f
   where not exists(select 1 from public.shipment_freight_obligations o
                     where o.charge_id=f.charge_id
                       and o.status in('paid','company'))
   limit 1;
  if v_charge is not null then
    v_modality:='auction';
    select paid_at into v_paid_at from public.charges where id=v_charge;
  else
    select f.order_id into v_store
      from public.available_store_freight(p_customer,p_day) f
     where not exists(select 1 from public.shipment_freight_obligations o
                       where o.store_order_id=f.order_id
                         and o.status in('paid','company'))
     limit 1;
    if v_store is not null then
      v_modality:='store';
      select paid_at into v_paid_at from public.store_orders where id=v_store;
    else
      select f.order_id into v_envelope
        from public.available_envelope_freight(p_customer,p_day) f
       where not exists(select 1 from public.shipment_freight_obligations o
                         where o.envelope_order_id=f.order_id
                           and o.status in('paid','company'))
       limit 1;
      if v_envelope is null then return false; end if;
      v_modality:='envelope';
      select created_at into v_paid_at
        from public.envelope_orders where id=v_envelope;
    end if;
  end if;

  update public.shipment_freight_obligations
     set status='cancelled',updated_at=now()
   where customer_id=p_customer and shipping_date=p_day and status='due';
  insert into public.shipment_freight_obligations(
    customer_id,shipping_date,status,origin_modality,paid_modality,
    charge_id,store_order_id,envelope_order_id,paid_at,reason)
  values(p_customer,p_day,'paid',v_modality,v_modality,
    v_charge,v_store,v_envelope,coalesce(v_paid_at,now()),
    'Credito de frete legado materializado pela cotacao em 21/12/2026.');
  return true;
end $$;
revoke all on function public.freight_materialize_legacy_credit(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_materialize_legacy_credit(uuid,date)
  to service_role;

create or replace function public.freight_unified_quote(p_customer uuid, p_day date)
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
  if public.freight_materialize_legacy_credit(p_customer, p_day) then
    select * into o from public.shipment_freight_obligations
     where customer_id = p_customer and shipping_date = p_day
       and status in ('paid','company');
    return jsonb_build_object('status', coalesce(o.status,'paid'),
      'amount_cents', 0, 'shipping_date', p_day,
      'origin_modality', o.origin_modality,
      'paid_modality', o.paid_modality);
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
revoke all on function public.freight_unified_quote(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_unified_quote(uuid,date) to service_role;

-- 5) Fila de envios usa available_* vigentes, sem copia inline.
create or replace function public.shipping_freight_states_before_unified(
  p_customers uuid[], p_day date)
returns table(customer_id uuid, status text)
language sql stable security definer set search_path='' as $$
with
available as materialized (
 select input.customer_id from unnest(p_customers) input(customer_id)
 where exists(select 1 from public.available_shipment_freight(input.customer_id,p_day))
    or exists(select 1 from public.available_store_freight(input.customer_id,p_day))
    or exists(select 1 from public.available_envelope_freight(input.customer_id,p_day))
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
  where o.customer_id=any(p_customers)
  and (o.kind='freight' or coalesce(o.freight_cents,0)>0)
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
  where o.customer_id=any(p_customers)
  and (o.kind='freight' or coalesce(o.freight_cents,0)>0) and o.status='paid'
  and s.status in('pending','released')
  and (p_day is null or s.batch_date <= p_day)
 union
 select o.customer_id from public.shipment_freight_obligations o
  join public.shipments s on s.id=o.consumed_shipment_id
  where o.customer_id=any(p_customers) and o.status in('paid','company')
  and s.status in('pending','released')
  and (p_day is null or s.batch_date <= p_day)
)
select input.customer_id,case
 when av.customer_id is not null then 'paid'
 when aw.customer_id is not null then 'awaiting'
 when e.customer_id is not null then 'due'
 when a.customer_id is not null then 'paid'
 else 'none' end::text status
from unnest(p_customers) input(customer_id)
left join available av using(customer_id)
left join awaiting aw using(customer_id)
left join eligible e using(customer_id)
left join allocated a using(customer_id);
$$;
revoke all on function public.shipping_freight_states_before_unified(uuid[],date)
  from public,anon,authenticated;
grant execute on function public.shipping_freight_states_before_unified(uuid[],date)
  to service_role;

-- 2b) Backfill de consumo do que ja foi emitido, pela obrigacao da data.
insert into public.shipment_freight_usage(charge_id,shipment_id,customer_id)
select o.charge_id,s.id,s.customer_id
  from public.shipments s
  join public.shipment_freight_obligations o
    on o.customer_id=s.customer_id and o.shipping_date=s.batch_date
   and o.status='paid' and o.charge_id is not null
  join public.charges c on c.id=o.charge_id
   and c.status='approved' and c.freight_amount>0
 where s.status<>'cancelled'
   and not exists(select 1 from public.shipment_freight_usage u
                   where u.shipment_id=s.id)
on conflict(charge_id) do update
  set shipment_id=excluded.shipment_id,created_at=now()
  where exists(select 1 from public.shipments old
                where old.id=shipment_freight_usage.shipment_id
                  and old.status='cancelled');

insert into public.shipment_store_freight_usage(order_id,shipment_id,customer_id)
select o.store_order_id,s.id,s.customer_id
  from public.shipments s
  join public.shipment_freight_obligations o
    on o.customer_id=s.customer_id and o.shipping_date=s.batch_date
   and o.status='paid' and o.store_order_id is not null
  join public.store_orders so on so.id=o.store_order_id
   and so.payment_status='paid' and so.freight_amount>0
 where s.status<>'cancelled'
   and not exists(select 1 from public.shipment_store_freight_usage u
                   where u.shipment_id=s.id)
on conflict(order_id) do update
  set shipment_id=excluded.shipment_id
  where exists(select 1 from public.shipments old
                where old.id=shipment_store_freight_usage.shipment_id
                  and old.status='cancelled');

update public.envelope_orders e set shipment_id=s.id
  from public.shipments s, public.shipment_freight_obligations o
 where o.customer_id=s.customer_id and o.shipping_date=s.batch_date
   and o.status='paid' and o.envelope_order_id=e.id
   and s.status<>'cancelled'
   and (e.shipment_id is null
        or exists(select 1 from public.shipments old
                   where old.id=e.shipment_id and old.status='cancelled'));

update public.shipment_freight_obligations o
   set consumed_shipment_id=s.id,
       consumed_at=coalesce(o.consumed_at,now()),
       updated_at=now()
  from public.shipments s
 where s.customer_id=o.customer_id and s.batch_date=o.shipping_date
   and s.status<>'cancelled'
   and o.status in('paid','company')
   and o.consumed_shipment_id is null
   and (o.status='company'
        or exists(select 1 from public.shipment_freight_usage u
                   where u.shipment_id=s.id and u.charge_id=o.charge_id)
        or exists(select 1 from public.shipment_store_freight_usage u
                   where u.shipment_id=s.id and u.order_id=o.store_order_id)
        or exists(select 1 from public.envelope_orders e
                   where e.id=o.envelope_order_id and e.shipment_id=s.id));

-- 4) Overloads ambiguos/inseguros.
drop function if exists public.postpone_report_items(uuid[],uuid[],uuid[],text,text);
drop function if exists public.get_due_freight_periods_before_checkout(uuid);
drop function if exists public.get_due_freight_periods_before_store(uuid);
drop function if exists public.available_shipment_freight(uuid);
drop function if exists public.available_store_freight(uuid);
drop function if exists public.shipping_freight_states(uuid[]);
