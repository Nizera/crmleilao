-- Prioridade 1 (Daniel, 28/12/2026): a data de envio cadastrada no
-- item e a chave unica do frete, nunca o periodo de compra/cadastro.
-- Item cadastrado hoje com envio 29/12 usa o frete de 29/12 (ja pago,
-- nao cobra de novo); item de hoje com envio 05/01 cobra o de 05/01.
--
-- O que muda, sem mudar valor nem regra de quem deve:
-- 1) A cobranca passa a gravar explicitamente a data de envio que
--    esta pagando (charges.freight_shipping_date e
--    charge_freight_items.shipping_date). freight_period continua
--    gravado (= envio - 7) so como historico/compatibilidade.
-- 2) A baixa do Pix aprovado cai somente na obrigacao daquela data
--    gravada, mesmo que os lotes da cobranca tenham sido adiados
--    depois da geracao (caso Bruno Amim: Pix de 29/12 baixando em
--    05/01 porque a obrigacao tinha sido movida).
-- 3) get_due_freight_shipping_dates e a fonte nova, por data de
--    envio; get_due_freight_periods vira wrapper de compatibilidade
--    (periodo = envio - 7), com resultado equivalente ao anterior.
-- 4) Adiamento de lote/pacotinho (alem do premio de rifa da PR #97 e
--    do alterar-envio em lote): a obrigacao so acompanha se nada
--    despachavel restar na data de origem; restando item, a origem
--    fica e o destino ganha a sua. Lote novo com valor ja nasce com
--    a obrigacao da sua data de envio (devido visivel, nao silencioso).

alter table public.charge_freight_items
  add column if not exists shipping_date date;
update public.charge_freight_items
   set shipping_date=freight_period+7
 where shipping_date is null and freight_period is not null;

alter table public.charges
  add column if not exists freight_shipping_date date;
update public.charges c
   set freight_shipping_date=(select min(f.shipping_date)
                                from public.charge_freight_items f
                               where f.charge_id=c.id)
 where c.freight_shipping_date is null
   and exists(select 1 from public.charge_freight_items f where f.charge_id=c.id);

-- Item de frete sempre com as duas datas coerentes: quem grava uma,
-- a outra e derivada. A chave e shipping_date; periodo e historico.
create or replace function public.charge_freight_item_dates()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.shipping_date is null and new.freight_period is not null then
    new.shipping_date:=new.freight_period+7;
  end if;
  if new.freight_period is null and new.shipping_date is not null then
    new.freight_period:=new.shipping_date-7;
  end if;
  return new;
end $$;
revoke all on function public.charge_freight_item_dates() from public,anon,authenticated,service_role;
drop trigger if exists charge_freight_item_dates on public.charge_freight_items;
create trigger charge_freight_item_dates
  before insert or update of shipping_date,freight_period on public.charge_freight_items
  for each row execute function public.charge_freight_item_dates();

-- Data de envio que a cobranca esta pagando: a gravada na geracao
-- manda. Lotes atuais/periodo so valem como legado sem data gravada,
-- para adiamento posterior nao redirecionar a baixa.
create or replace function public.charge_freight_shipping_date(p_charge uuid)
returns date language sql stable security definer set search_path='' as $$
  select coalesce(
    (select min(f.shipping_date) from public.charge_freight_items f
      where f.charge_id=c.id and f.shipping_date is not null),
    c.freight_shipping_date,
    (select min(l.shipping_date) from public.lots l
      where l.charge_id=c.id
         or l.id in (select f.first_lot_id from public.charge_freight_items f
                      where f.charge_id=c.id and f.first_lot_id is not null)),
    c.freight_period+7)
  from public.charges c where c.id=p_charge;
$$;
revoke all on function public.charge_freight_shipping_date(uuid) from public,anon,authenticated;
grant execute on function public.charge_freight_shipping_date(uuid) to service_role;

-- Frete devido por data de envio: uma linha por data distinta dos
-- lotes elegiveis cuja cotacao unificada esteja 'due', mais a
-- obrigacao devida mais antiga de origem cobravel em data sem lote
-- (external fora: reposicao/premio externo e frete da empresa).
create or replace function public.get_due_freight_shipping_dates(p_customer uuid)
returns table(shipping_date date, first_lot_id uuid, freight_amount numeric)
language plpgsql security definer set search_path='' as $$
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
      return query select rec.day,rec.first_id,20::numeric;
    end if;
  end loop;
  select o.* into ob from public.shipment_freight_obligations o
   where o.customer_id=p_customer and o.origin_modality<>'external'
     and o.status='due'
     and not exists(select 1 from public.lots l
       where l.customer_id=p_customer and l.status in('pending_payment','paid')
         and l.shipping_date=o.shipping_date
         and (l.arremate_value>0 or l.voucher_amount>0))
   order by o.shipping_date,o.created_at limit 1;
  if found then
    q:=public.freight_unified_quote(p_customer,ob.shipping_date);
    if q->>'status'='due' then
      return query select ob.shipping_date,null::uuid,20::numeric;
    end if;
  end if;
  return;
end $$;
revoke all on function public.get_due_freight_shipping_dates(uuid) from public,anon,authenticated;
grant execute on function public.get_due_freight_shipping_dates(uuid) to service_role;

-- Compatibilidade: telas/rotinas antigas continuam recebendo periodo,
-- agora derivado da data de envio (equivalente ao resultado da PR #97).
create or replace function public.get_due_freight_periods(p_customer uuid)
returns table(freight_period date, first_lot_id uuid, freight_amount numeric)
language sql security definer set search_path='' as $$
  select d.shipping_date-7,d.first_lot_id,d.freight_amount
    from public.get_due_freight_shipping_dates(p_customer) d;
$$;
revoke all on function public.get_due_freight_periods(uuid) from public,anon,authenticated;
grant execute on function public.get_due_freight_periods(uuid) to service_role;

-- Reserva grava a data de envio em cada item e na cobranca.
create or replace function public.reserve_charge_freights(p_charge uuid, p_lots uuid[])
returns numeric language plpgsql security definer set search_path='' as $$
declare c public.charges%rowtype; f record; total numeric:=0; modality text;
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
  for f in select * from public.get_due_freight_shipping_dates(c.customer_id) loop
    if f.first_lot_id is not null
       and exists(select 1 from public.lots where id=f.first_lot_id and status='pending_payment')
       and not(f.first_lot_id=any(p_lots))
    then raise exception 'Inclua todos os lotes pendentes no pagamento acumulado.'; end if;
    select case when origin_modality='raffle' and f.first_lot_id is null
                then 'raffle' else 'auction' end
      into modality from public.shipment_freight_obligations
     where customer_id=c.customer_id and shipping_date=f.shipping_date
       and status in('due','reserved','paid','company');
    modality:=coalesce(modality,'auction');
    if public.freight_obligation_reserve(c.customer_id,f.shipping_date,modality,c.id,null,null)=0
    then continue; end if;
    insert into public.charge_freight_items(
      charge_id,customer_id,freight_period,shipping_date,freight_amount,first_lot_id,status)
    values(c.id,c.customer_id,f.shipping_date-7,f.shipping_date,20,f.first_lot_id,c.status);
    total:=total+20;
  end loop;
  update public.charges set freight_amount=total,
    freight_period=(select min(freight_period) from public.charge_freight_items where charge_id=c.id),
    freight_shipping_date=(select min(shipping_date) from public.charge_freight_items where charge_id=c.id),
    amount=coalesce((select sum(arremate_value) from public.lots where id=any(p_lots)),0)+total
   where id=c.id;
  return total;
end $$;
revoke all on function public.reserve_charge_freights(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.reserve_charge_freights(uuid,uuid[]) to service_role;

-- Baixa/reserva da cobranca somente na(s) data(s) gravada(s) nela.
-- Cobranca com frete de duas datas baixa cada obrigacao na sua data;
-- legado sem item gravado usa a data derivada uma unica vez.
create or replace function public.sync_freight_obligation_from_charge()
returns trigger language plpgsql security definer set search_path='' as $$
declare day date; modality text; v_any boolean:=false;
begin
  if coalesce(new.freight_amount,0)<=0 then return new; end if;
  for day in
    select distinct f.shipping_date from public.charge_freight_items f
     where f.charge_id=new.id and f.shipping_date is not null
  loop
    v_any:=true;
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
       where charge_id=new.id and shipping_date=day and status='reserved';
    end if;
  end loop;
  if not v_any then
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
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_charge() from public,anon,authenticated,service_role;

-- Adiamento (lote/pacotinho/premio): obrigacao so acompanha se nada
-- despachavel restar na origem. Helper unico para todos os caminhos.
create or replace function public.freight_obligation_on_date_change(
  p_customer uuid,p_from date,p_to date,p_origin text)
returns void language plpgsql security definer set search_path='' as $$
declare v_remaining integer;
begin
  if p_customer is null or p_from is null or p_to is null or p_from=p_to then
    if p_to is not null then
      perform public.freight_obligation_ensure(p_customer,p_to,p_origin);
    end if;
    return;
  end if;
  select
    (select count(*) from public.lots
      where customer_id=p_customer and shipping_date=p_from
        and status in('paid','pending_payment') and shipped_at is null)
    + (select count(*) from public.logistics_pending
        where customer_id=p_customer and shipping_date=p_from
          and cancelled_at is null)
    + (select count(*) from public.store_orders so
        where so.customer_id=p_customer and so.shipping_date=p_from
          and so.payment_status='paid' and so.fulfillment_status<>'fulfilled'
          and exists(select 1 from public.store_order_items i
                      where i.order_id=so.id and i.delivery_kind='physical'))
    into v_remaining;
  if v_remaining=0 then
    if exists(select 1 from public.shipment_freight_obligations
       where customer_id=p_customer and shipping_date=p_to
         and status in('due','reserved','paid','company')) then
      update public.shipment_freight_obligations set status='cancelled',updated_at=now()
       where customer_id=p_customer and shipping_date=p_from
         and status='due';
    else
      update public.shipment_freight_obligations
         set shipping_date=p_to,updated_at=now()
       where customer_id=p_customer and shipping_date=p_from
         and status in('due','paid','company');
    end if;
  end if;
  perform public.freight_obligation_ensure(p_customer,p_to,p_origin);
end $$;
revoke all on function public.freight_obligation_on_date_change(uuid,date,date,text)
  from public,anon,authenticated;
grant execute on function public.freight_obligation_on_date_change(uuid,date,date,text)
  to service_role;

-- Lote novo com valor nasce com a obrigacao da sua data de envio;
-- troca de data segue a mesma trava do adiamento parcial. Lote de
-- brinde (valor e voucher zero) nao cria obrigacao.
create or replace function public.ensure_lot_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.shipping_date is null
     or new.status not in('pending_payment','paid')
     or (coalesce(new.arremate_value,0)<=0 and coalesce(new.voucher_amount,0)<=0)
  then return new; end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'auction');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'auction');
  end if;
  return new;
end $$;
revoke all on function public.ensure_lot_freight_obligation() from public,anon,authenticated,service_role;
drop trigger if exists ensure_lot_freight_obligation on public.lots;
create trigger ensure_lot_freight_obligation
  after insert or update of shipping_date,status on public.lots
  for each row execute function public.ensure_lot_freight_obligation();

-- Pacotinho fisico: mesma trava. Reposicao fica fora (frete da
-- empresa) e premio de rifa continua no trigger proprio da PR #97.
create or replace function public.ensure_envelope_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.source_kind<>'envelope' or new.cancelled_at is not null
     or new.shipping_date is null
  then return new; end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'envelope');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'envelope');
  end if;
  return new;
end $$;
revoke all on function public.ensure_envelope_freight_obligation() from public,anon,authenticated,service_role;
drop trigger if exists ensure_envelope_freight_obligation on public.logistics_pending;
create trigger ensure_envelope_freight_obligation
  after insert or update of shipping_date,cancelled_at on public.logistics_pending
  for each row execute function public.ensure_envelope_freight_obligation();

-- Cobranca criada direto com freight_period/freight_shipping_date:
-- item nasce com a data de envio gravada, nao derivada depois.
create or replace function public.sync_charge_freight_items() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' and new.freight_amount>0
    and (new.freight_period is not null or new.freight_shipping_date is not null) then
  insert into public.charge_freight_items(
    charge_id,customer_id,freight_period,shipping_date,freight_amount,status)
  values(new.id,new.customer_id,
         coalesce(new.freight_period,new.freight_shipping_date-7),
         coalesce(new.freight_shipping_date,new.freight_period+7),
         new.freight_amount,new.status);
 elsif tg_op='UPDATE' then
  update public.charge_freight_items set status=new.status where charge_id=new.id;
 end if;
 return new;
end; $$;
revoke all on function public.sync_charge_freight_items() from public,anon,authenticated;
