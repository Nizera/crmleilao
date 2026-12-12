-- Correções locais da revisão 522a734..25f46dd.
-- Não repara dados históricos nem altera valores de pagamentos existentes.
begin;

-- A action usa a sessão authenticated, com autorização de equipe no banco.
create or replace function public.record_external_freight_payment(
  p_customer uuid, p_day date, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare receipt uuid;
begin
  if public.has_staff_write() is not true then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  receipt := public.record_external_freight_payment_before_unified(p_customer,p_day,p_reason);
  perform public.freight_obligation_ensure(p_customer,p_day,'external');
  update public.shipment_freight_obligations
     set status='paid',paid_modality='external',charge_id=receipt,
         reason=p_reason,paid_at=coalesce(paid_at,now()),updated_at=now()
   where customer_id=p_customer and shipping_date=p_day
     and status in ('due','reserved','paid');
  return receipt;
end $$;
revoke all on function public.record_external_freight_payment(uuid,date,text) from public,anon;
grant execute on function public.record_external_freight_payment(uuid,date,text) to authenticated,service_role;

-- Uma mudança de data só leva o crédito quando a origem fica sem itens.
-- A trava é a mesma da emissão/alteração; o helper é interno aos triggers.
create or replace function public.move_freight_obligation_if_empty(
  p_customer uuid, p_from date, p_to date) returns void
language plpgsql security definer set search_path = '' as $$
declare origin public.shipment_freight_obligations%rowtype;
declare destination public.shipment_freight_obligations%rowtype;
begin
  if p_customer is null or p_from is null or p_to is null or p_from=p_to then return; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  if exists(select 1 from public.lots where customer_id=p_customer and shipping_date=p_from
              and status='paid' and shipped_at is null)
     or exists(select 1 from public.logistics_pending where customer_id=p_customer
                and shipping_date=p_from and cancelled_at is null)
     or exists(select 1 from public.store_orders o where o.customer_id=p_customer
                and o.shipping_date=p_from and o.payment_status='paid'
                and o.fulfillment_status<>'fulfilled'
                and exists(select 1 from public.store_order_items i
                            where i.order_id=o.id and i.delivery_kind='physical')) then
    return;
  end if;
  select * into origin from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_from
     and status in ('due','reserved','paid','company') for update;
  if not found then return; end if;
  select * into destination from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_to
     and status in ('due','reserved','paid','company') for update;
  if not found then
    update public.shipment_freight_obligations set shipping_date=p_to,updated_at=now() where id=origin.id;
  elsif destination.status in ('due','reserved') and origin.status in ('paid','company','reserved') then
    update public.shipment_freight_obligations set status='cancelled',updated_at=now() where id=destination.id;
    update public.shipment_freight_obligations set shipping_date=p_to,updated_at=now() where id=origin.id;
  elsif origin.status='due' then
    update public.shipment_freight_obligations set status='cancelled',updated_at=now() where id=origin.id;
  end if;
end $$;
revoke all on function public.move_freight_obligation_if_empty(uuid,date,date) from public,anon,authenticated,service_role;

create or replace function public.ensure_raffle_freight_obligation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.source_kind<>'raffle' or new.cancelled_at is not null or new.shipping_date is null
     or (new.created_at at time zone 'America/Sao_Paulo')::date<date '2026-12-07' then return new; end if;
  if tg_op='UPDATE' and old.customer_id=new.customer_id and old.shipping_date is distinct from new.shipping_date then
    perform public.move_freight_obligation_if_empty(new.customer_id,old.shipping_date,new.shipping_date);
  end if;
  perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'raffle');
  return new;
end $$;
revoke all on function public.ensure_raffle_freight_obligation() from public,anon,authenticated,service_role;

-- O pagamento pertence à obrigação já vinculada ao comprovante. Se só uma
-- parte dos itens mudar, um novo UPDATE de status não pode pagar outra data.
create or replace function public.sync_freight_obligation_from_store()
returns trigger language plpgsql security definer set search_path = '' as $$
declare day date;
begin
  if coalesce(new.freight_amount,0)<=0 or new.shipping_date is null then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.customer_id::text,0));
  if tg_op='UPDATE' and old.customer_id=new.customer_id and old.shipping_date is distinct from new.shipping_date
     and new.payment_status in ('creating','pending','partially_refunded','payment_review','paid') then
    perform public.move_freight_obligation_if_empty(new.customer_id,old.shipping_date,new.shipping_date);
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'store');
  end if;
  select shipping_date into day from public.shipment_freight_obligations
   where customer_id=new.customer_id and store_order_id=new.id
     and status in ('reserved','paid') order by created_at,id limit 1;
  day := coalesce(day,new.shipping_date);
  if new.payment_status='paid' then
    perform public.freight_obligation_ensure(new.customer_id,day,'store');
    update public.shipment_freight_obligations
       set status='paid',paid_modality='store',store_order_id=new.id,
           paid_at=coalesce(new.paid_at,now()),updated_at=now()
     where customer_id=new.customer_id and shipping_date=day and status in ('due','reserved','paid');
  elsif new.payment_status in ('creating','pending','partially_refunded','payment_review') then
    perform public.freight_obligation_reserve(new.customer_id,day,'store',null,new.id,null);
  else
    update public.shipment_freight_obligations
       set status='due',reserved_modality=null,store_order_id=null,updated_at=now()
     where store_order_id=new.id and status='reserved';
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_store() from public,anon,authenticated,service_role;

create or replace function public.sync_freight_obligation_from_envelope()
returns trigger language plpgsql security definer set search_path = '' as $$
declare day date;
begin
  if not (new.kind='freight' or coalesce(new.freight_cents,0)>0) or new.shipping_date is null then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.customer_id::text,0));
  if tg_op='UPDATE' and old.customer_id=new.customer_id and old.shipping_date is distinct from new.shipping_date
     and new.status in ('creating','pending','review','paid') then
    perform public.move_freight_obligation_if_empty(new.customer_id,old.shipping_date,new.shipping_date);
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'envelope');
  end if;
  select shipping_date into day from public.shipment_freight_obligations
   where customer_id=new.customer_id and envelope_order_id=new.id
     and status in ('reserved','paid') order by created_at,id limit 1;
  day := coalesce(day,new.shipping_date);
  if new.status='paid' then
    perform public.freight_obligation_ensure(new.customer_id,day,'envelope');
    update public.shipment_freight_obligations
       set status='paid',paid_modality='envelope',envelope_order_id=new.id,
           paid_at=coalesce(new.paid_at,now()),updated_at=now()
     where customer_id=new.customer_id and shipping_date=day and status in ('due','reserved','paid');
  elsif new.status in ('creating','pending','review') then
    perform public.freight_obligation_reserve(new.customer_id,day,'envelope',null,null,new.id);
  else
    update public.shipment_freight_obligations
       set status='due',reserved_modality=null,envelope_order_id=null,updated_at=now()
     where envelope_order_id=new.id and status='reserved';
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_envelope() from public,anon,authenticated,service_role;

-- Os leitores legados também respeitam onde o comprovante ficou alocado.
-- Sem isso, um pedido transferido pareceria pago no destino pelo fallback,
-- mesmo com sua obrigação paga mantida na origem por haver outros itens lá.
-- Crédito antigo ainda pode acumular quando não há necessidade anterior.
create or replace function public.available_shipment_freight(p_customer uuid,p_day date)
returns table(charge_id uuid) language sql stable security definer set search_path='' as $$
 select c.id from public.charges c
 left join lateral (
   select o.shipping_date from public.shipment_freight_obligations o
    where o.customer_id=c.customer_id and o.charge_id=c.id and o.status in ('paid','reserved','company')
    order by (o.shipping_date=p_day) desc,o.shipping_date,o.id limit 1
 ) allocated on true
 cross join lateral (select coalesce(allocated.shipping_date,public.charge_freight_shipping_date(c.id)) as day) credit
 where c.customer_id=p_customer and c.status='approved' and c.freight_amount>0
 and not exists(select 1 from public.shipment_freight_usage u join public.shipments s on s.id=u.shipment_id
                 where u.charge_id=c.id and s.status<>'cancelled')
 and (p_day is null or credit.day is null or credit.day<=p_day)
 and not (credit.day<p_day and public.earlier_freight_need(p_customer,p_day))
 order by c.paid_at nulls last,c.created_at,c.id;
$$;
revoke all on function public.available_shipment_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_shipment_freight(uuid,date) to service_role;

create or replace function public.available_store_freight(p_customer uuid,p_day date)
returns table(order_id uuid) language sql stable security definer set search_path='' as $$
 select s.id from public.store_orders s
 left join lateral (
   select o.shipping_date from public.shipment_freight_obligations o
    where o.customer_id=s.customer_id and o.store_order_id=s.id and o.status in ('paid','reserved','company')
    order by (o.shipping_date=p_day) desc,o.shipping_date,o.id limit 1
 ) allocated on true
 cross join lateral (select coalesce(allocated.shipping_date,s.shipping_date) as day) credit
 where s.customer_id=p_customer and s.payment_status='paid' and s.freight_amount>0
 and not exists(select 1 from public.shipment_store_freight_usage u join public.shipments sh on sh.id=u.shipment_id
                 where u.order_id=s.id and sh.status<>'cancelled')
 and (p_day is null or credit.day is null or credit.day<=p_day)
 and not (credit.day<p_day and public.earlier_freight_need(p_customer,p_day))
 order by s.paid_at nulls last,s.created_at,s.id;
$$;
revoke all on function public.available_store_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_store_freight(uuid,date) to service_role;

create or replace function public.available_envelope_freight(p_customer uuid,p_day date)
returns table(order_id uuid) language sql stable security definer set search_path='' as $$
 select e.id from public.envelope_orders e
 left join lateral (
   select o.shipping_date from public.shipment_freight_obligations o
    where o.customer_id=e.customer_id and o.envelope_order_id=e.id and o.status in ('paid','reserved','company')
    order by (o.shipping_date=p_day) desc,o.shipping_date,o.id limit 1
 ) allocated on true
 cross join lateral (select coalesce(allocated.shipping_date,e.shipping_date) as day) credit
 where e.customer_id=p_customer and e.kind='freight' and e.status='paid'
 and (e.shipment_id is null or exists(select 1 from public.shipments s where s.id=e.shipment_id and s.status='cancelled'))
 and (p_day is null or credit.day is null or credit.day<=p_day)
 and not (credit.day<p_day and public.earlier_freight_need(p_customer,p_day))
 order by e.created_at,e.id;
$$;
revoke all on function public.available_envelope_freight(uuid,date) from public,anon,authenticated;
grant execute on function public.available_envelope_freight(uuid,date) to service_role;

-- Se o crédito ficou nos itens da origem, o novo envio precisa continuar
-- pagável pelo Pix avulso. Antes esse caminho aceitava somente obrigação de rifa.
create or replace function public.get_due_freight_periods(p_customer uuid)
returns table(freight_period date, first_lot_id uuid, freight_amount numeric)
language plpgsql security definer set search_path = '' as $$
declare rec record; ob public.shipment_freight_obligations%rowtype; q jsonb;
begin
  for rec in
    select l.shipping_date as day,(array_agg(l.id order by l.created_at,l.id))[1] as first_id
      from public.lots l
     where l.customer_id=p_customer and l.status in ('pending_payment','paid')
       and l.shipping_date is not null and (l.arremate_value>0 or l.voucher_amount>0)
       and not exists(select 1 from public.lot_freight_waivers w where w.lot_id=l.id and w.customer_id=l.customer_id)
       and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id
                       where sl.lot_id=l.id and s.status<>'cancelled')
     group by l.shipping_date order by l.shipping_date
  loop
    q:=public.freight_unified_quote(p_customer,rec.day);
    if q->>'status'='due' then return query select rec.day-7,rec.first_id,20::numeric; end if;
  end loop;
  select o.* into ob from public.shipment_freight_obligations o
   where o.customer_id=p_customer and o.origin_modality in ('raffle','store','envelope') and o.status='due'
     and not exists(select 1 from public.lots l where l.customer_id=p_customer
       and l.status in ('pending_payment','paid') and l.shipping_date=o.shipping_date
       and (l.arremate_value>0 or l.voucher_amount>0))
   order by o.shipping_date,o.created_at limit 1;
  if found then
    q:=public.freight_unified_quote(p_customer,ob.shipping_date);
    if q->>'status'='due' then return query select ob.shipping_date-7,null::uuid,20::numeric; end if;
  end if;
  return;
end $$;
revoke all on function public.get_due_freight_periods(uuid) from public,anon,authenticated;
grant execute on function public.get_due_freight_periods(uuid) to service_role;

-- Apenas o subtotal das mercadorias entra na declaração. O resto em
-- centavos é distribuído pela sequência, independentemente da ordem de abertura.
create or replace function public.open_envelope_unit(p_customer uuid,p_unit uuid,p_roll integer,p_player_roll integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u public.envelope_units%rowtype; o public.envelope_orders%rowtype; reward_rarity text; reward_player text; cumulative numeric:=0; idx integer; lid uuid; players jsonb; subtotal integer; declared_cents integer;
begin
 if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false) then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
 if p_roll not between 0 and 999999 or p_player_roll not between 0 and 999999 then raise exception 'Sorteio inválido.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select * into u from public.envelope_units where id=p_unit and customer_id=p_customer for update;
 if not found then raise exception 'Pacotinho não encontrado.'; end if;
 select * into o from public.envelope_orders where id=u.order_id for update;
 if o.status<>'paid' then raise exception 'O pagamento ainda não foi aprovado.'; end if;
 if u.opened_at is not null then return to_jsonb(u); end if;
 if o.admin_grant_batch is not null and exists(
   select 1 from public.logistics_pending p
   where p.id=o.grant_logistics_id and p.cancelled_at is not null)
 then raise exception 'Este prêmio foi cancelado na separação. Fale com a equipe.'; end if;
 for idx in 0..3 loop
  cumulative:=cumulative+(o.snapshot->'chances'->>idx)::numeric;
  if p_roll<cumulative*10000 then reward_rarity:=(array['Lilás','Bronze','Prata','Dourada'])[idx+1]; exit; end if;
 end loop;
 players:=o.snapshot->'players'; reward_player:=players->>(floor(p_player_roll::numeric*jsonb_array_length(players)/1000000)::int);
 if o.admin_grant_batch is not null then
  update public.envelope_units set player=reward_player,rarity=reward_rarity,opened_at=now()
   where id=u.id returning * into u;
  insert into public.envelope_events(order_id,event,detail) values(o.id,'opened',jsonb_build_object('unit_id',u.id,'player',u.player,'rarity',u.rarity,'admin_grant',true,'logistics_id',o.grant_logistics_id,'declared_value',0));
  return to_jsonb(u);
 end if;
 subtotal:=o.amount_cents-o.freight_cents;
 declared_cents:=subtotal/o.quantity+case when u.sequence<=subtotal%o.quantity then 1 else 0 end;
 insert into public.logistics_pending(customer_id,title,quantity,reason,shipping_date,source_kind,shipping_declared_value)
 values(p_customer,reward_player||' · '||reward_rarity,1,'Pacotinho '||(o.snapshot->>'name')||' · Compra '||o.code,
 public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date),'envelope',declared_cents::numeric/100) returning id into lid;
 update public.envelope_units set player=reward_player,rarity=reward_rarity,opened_at=now(),logistics_id=lid where id=u.id returning * into u;
 insert into public.envelope_events(order_id,event,detail) values(o.id,'opened',jsonb_build_object('unit_id',u.id,'player',u.player,'rarity',u.rarity));
 return to_jsonb(u);
end; $$;
revoke all on function public.open_envelope_unit(uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.open_envelope_unit(uuid,uuid,integer,integer) to service_role;

commit;
