-- Estresse maximo de frete (Daniel, 28/12/2026): correcoes das falhas
-- reproduziveis dos 3 testadores sobre as PRs #97/#98/#99 (f4130b5).
-- Regras que NAO mudam: R$ 20 uma vez por cliente+data de envio,
-- data de envio do item e a chave, adiamento parcial cobra destino,
-- adiamento total acompanha sem recobrar, premio externo/reposicao
-- continua empresa, nenhum dado real e limpo/apagado aqui.
--
-- ALTA1 item cancelado/expirado/anulado nao deixa devido orfao cobravel.
-- ALTA2 adiamento total move tambem a reservada (Pix pendente) e a
--       data gravada na cobranca, sem nascer segundo frete no destino.
-- ALTA3 segundo Pix aprovado na mesma data nao sobrescreve a amarra:
--       vira credito visivel e aplicavel; estorno desfaz a fonte certa
--       e promove o credito; Pix apos empresa tambem vira credito.
-- ALTA4 caixa que saiu sem pago/empresa aparece em excecoes e o
--       pagamento posterior nasce consumido por aquela caixa, nunca
--       reutilizavel numa segunda caixa.
-- ALTA5 consumo duplicado explode no claim ANTES do debito SuperFrete
--       (app passa a chamar claim_shipment_freight) e o revert do
--       payShipment libera o consumo da etiqueta pending.
-- MEDIA loja pedido->itens cria obrigacao; adiamento total com destino
--       devido nao recobra; item novo apos caixa postada ganha novo
--       devido da mesma data; reservada sem fonte/vencida destrava;
--       sweep/excecoes ganham chamador (cron + tela de envios);
--       auditoria com ator/caixa/fonte e reason so quando muda.
-- BAIXA batch_date de caixa postada nao muda, cancelar pos-entrega e
--       bloqueado, company passado sem consumo entra nas excecoes.
-- Valor declarado em formato BR e correcao de app (shipment-values).

begin;

-- ------------------------------------------------------------------
-- 0) Credito de frete duplicado: dinheiro que entrou a mais nunca some.
-- ------------------------------------------------------------------
create table if not exists public.shipment_freight_credits(
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id),
  amount_cents integer not null default 2000 check(amount_cents=2000),
  status text not null default 'available'
    check(status in('available','applied','cancelled')),
  origin_shipping_date date,
  origin_modality text
    check(origin_modality is null or origin_modality in('auction','store','raffle','envelope','external')),
  charge_id uuid references public.charges(id),
  store_order_id uuid references public.store_orders(id),
  envelope_order_id uuid references public.envelope_orders(id),
  applied_obligation_id uuid references public.shipment_freight_obligations(id),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check(num_nonnulls(charge_id,store_order_id,envelope_order_id)=1)
);
create unique index if not exists shipment_freight_credits_charge_uidx
  on public.shipment_freight_credits(charge_id) where charge_id is not null;
create unique index if not exists shipment_freight_credits_store_uidx
  on public.shipment_freight_credits(store_order_id) where store_order_id is not null;
create unique index if not exists shipment_freight_credits_envelope_uidx
  on public.shipment_freight_credits(envelope_order_id) where envelope_order_id is not null;
create index if not exists shipment_freight_credits_available_idx
  on public.shipment_freight_credits(customer_id,created_at)
  where status='available';
alter table public.shipment_freight_credits enable row level security;
revoke all on public.shipment_freight_credits from public,anon,authenticated;
grant all on public.shipment_freight_credits to service_role;

-- Segundo frete da mesma data apos a caixa sair: a obrigacao paga e
-- consumida continua historico e um novo devido pode coexistir. O
-- indice passa a garantir uma unica obrigacao "viva" por data
-- (devida/reservada ou paga/empresa ainda nao consumida).
drop index if exists public.shipment_freight_obligations_active_uidx;
create unique index shipment_freight_obligations_active_uidx
  on public.shipment_freight_obligations(customer_id,shipping_date)
  where status in('due','reserved')
     or (status in('paid','company') and consumed_at is null);

-- Auditoria com caixa e fonte da mudanca.
alter table public.shipment_freight_obligation_audit
  add column if not exists shipment_id uuid,
  add column if not exists charge_id uuid,
  add column if not exists store_order_id uuid,
  add column if not exists envelope_order_id uuid;

-- ------------------------------------------------------------------
-- 1) O que ainda precisa sair na data (fonte unica de "tem mercadoria").
-- ------------------------------------------------------------------
create or replace function public.freight_dispatchable_count(
  p_customer uuid,p_day date)
returns integer language sql stable security definer set search_path='' as $$
  select
    (select count(*)::int from public.lots l
      where l.customer_id=p_customer and l.shipping_date=p_day
        and l.status in('paid','pending_payment') and l.shipped_at is null
        and not exists(select 1 from public.shipment_lots sl
          join public.shipments s on s.id=sl.shipment_id
          where sl.lot_id=l.id and s.status in('released','posted','delivered')))
    + (select count(*)::int from public.logistics_pending p
        where p.customer_id=p_customer and p.shipping_date=p_day
          and p.cancelled_at is null
          and (p.shipment_id is null or exists(
            select 1 from public.shipments s
             where s.id=p.shipment_id and s.status in('pending','cancelled'))))
    + (select count(*)::int from public.store_orders so
        where so.customer_id=p_customer and so.shipping_date=p_day
          and so.payment_status not in('cancelled','expired','failed','refunded')
          and so.fulfillment_status<>'fulfilled'
          and exists(select 1 from public.store_order_items i
                      where i.order_id=so.id and i.delivery_kind='physical')
          and (so.shipment_id is null or exists(
            select 1 from public.shipments s
             where s.id=so.shipment_id and s.status in('pending','cancelled'))));
$$;
revoke all on function public.freight_dispatchable_count(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_dispatchable_count(uuid,date)
  to service_role;

-- Devido sem mercadoria nao cobra Pix: cancela (historico preservado).
-- Reservada com Pix pendente fica ate o Pix resolver: se pagar, vira
-- credito (secao 3); se expirar, a sync cancela em vez de voltar devido.
create or replace function public.freight_cancel_orphan_due(
  p_customer uuid,p_day date,p_reason text default null)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  if p_customer is null or p_day is null then return 0; end if;
  if public.freight_dispatchable_count(p_customer,p_day)>0 then return 0; end if;
  update public.shipment_freight_obligations
     set status='cancelled',updated_at=now(),
         reason=coalesce(p_reason,'Cancelada: sem item despachavel na data de envio.')
   where customer_id=p_customer and shipping_date=p_day and status='due';
  get diagnostics n=row_count;
  return n;
end $$;
revoke all on function public.freight_cancel_orphan_due(uuid,date,text)
  from public,anon,authenticated;
grant execute on function public.freight_cancel_orphan_due(uuid,date,text)
  to service_role;

-- ------------------------------------------------------------------
-- 2) Ensure: uma obrigacao viva por data. Paga consumida por caixa
--    postada/entregue + item novo na mesma data = novo devido.
--    Paga consumida por etiqueta apenas liberada (ainda nao postada)
--    nao recobra: o item pode entrar fisicamente naquela caixa
--    (caso Joao Felippe) e a excecao sinaliza para conferir.
-- ------------------------------------------------------------------
create or replace function public.freight_obligation_ensure(
  p_customer uuid,p_day date,p_origin text) returns uuid
language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; oid uuid;
begin
  if p_customer is null or p_day is null then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company')
   order by (consumed_at is not null),created_at
   limit 1;
  if found and (o.status in('due','reserved') or o.consumed_at is null) then
    return o.id;
  end if;
  if found and o.consumed_shipment_id is not null and not exists(
       select 1 from public.shipments s
        where s.id=o.consumed_shipment_id and s.status in('posted','delivered')) then
    return o.id;
  end if;
  insert into public.shipment_freight_obligations(customer_id,shipping_date,origin_modality)
  values(p_customer,p_day,p_origin) returning id into oid;
  return oid;
end $$;
revoke all on function public.freight_obligation_ensure(uuid,date,text)
  from public,anon,authenticated;
grant execute on function public.freight_obligation_ensure(uuid,date,text)
  to service_role;

-- ------------------------------------------------------------------
-- 3) Credito duplicado: registrar, aplicar num devido e estornar.
-- ------------------------------------------------------------------
create or replace function public.freight_record_duplicate_credit(
  p_customer uuid,p_day date,p_modality text,
  p_charge uuid default null,p_store uuid default null,p_envelope uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare cid uuid;
begin
  insert into public.shipment_freight_credits(
    customer_id,origin_shipping_date,origin_modality,
    charge_id,store_order_id,envelope_order_id,reason)
  values(p_customer,p_day,p_modality,p_charge,p_store,p_envelope,
    'Frete pago a mais na mesma data de envio: credito para o proximo envio.')
  on conflict do nothing
  returning id into cid;
  if cid is null then
    -- Reaprovacao apos estorno reativa o credito cancelado da fonte.
    update public.shipment_freight_credits
       set status='available',applied_obligation_id=null,updated_at=now()
     where status='cancelled'
       and ((p_charge is not null and charge_id=p_charge)
         or (p_store is not null and store_order_id=p_store)
         or (p_envelope is not null and envelope_order_id=p_envelope))
    returning id into cid;
  end if;
  return cid;
end $$;
revoke all on function public.freight_record_duplicate_credit(uuid,date,text,uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.freight_record_duplicate_credit(uuid,date,text,uuid,uuid,uuid)
  to service_role;

-- Caixa que ja saiu sem consumo amarra o pagamento posterior: o frete
-- pago nao fica reutilizavel numa segunda caixa (ALTA4).
create or replace function public.freight_bind_paid_to_exited_shipment(
  p_obligation uuid)
returns void language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; sid uuid;
begin
  select * into o from public.shipment_freight_obligations where id=p_obligation;
  if not found or o.status<>'paid' or o.consumed_at is not null then return; end if;
  if public.freight_dispatchable_count(o.customer_id,o.shipping_date)>0 then
    return;
  end if;
  select s.id into sid from public.shipments s
   where s.customer_id=o.customer_id and s.batch_date=o.shipping_date
     and s.status in('released','posted','delivered')
     and not exists(select 1 from public.shipment_freight_obligations x
                     where x.consumed_shipment_id=s.id)
   order by s.created_at limit 1;
  if sid is not null then
    perform public.record_freight_consumption(sid);
  end if;
end $$;
revoke all on function public.freight_bind_paid_to_exited_shipment(uuid)
  from public,anon,authenticated;
grant execute on function public.freight_bind_paid_to_exited_shipment(uuid)
  to service_role;

-- Aplica o credito disponivel mais antigo num devido da data.
create or replace function public.freight_apply_available_credit(
  p_customer uuid,p_day date)
returns boolean language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype;
        c public.shipment_freight_credits%rowtype;
begin
  if p_customer is null or p_day is null then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day and status='due'
   for update;
  if not found then return false; end if;
  select * into c from public.shipment_freight_credits
   where customer_id=p_customer and status='available'
   order by created_at limit 1 for update;
  if not found then return false; end if;
  update public.shipment_freight_obligations
     set status='paid',paid_modality=c.origin_modality,
         charge_id=c.charge_id,store_order_id=c.store_order_id,
         envelope_order_id=c.envelope_order_id,
         paid_at=now(),updated_at=now(),
         reason='Frete coberto por credito de pagamento duplicado anterior.'
   where id=o.id;
  update public.shipment_freight_credits
     set status='applied',applied_obligation_id=o.id,updated_at=now()
   where id=c.id;
  perform public.freight_bind_paid_to_exited_shipment(o.id);
  return true;
end $$;
revoke all on function public.freight_apply_available_credit(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_apply_available_credit(uuid,date)
  to service_role;

-- Pagamento de frete aprovado numa data, sem sobrescrever amarra:
-- devido/reservada vira paga amarrada a fonte; ja paga/empresa ou sem
-- mercadoria vira credito; mesma fonte reaprovada e noop.
create or replace function public.freight_settle_paid_source(
  p_customer uuid,p_day date,p_modality text,p_paid_at timestamptz,
  p_charge uuid default null,p_store uuid default null,p_envelope uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  if exists(select 1 from public.shipment_freight_obligations
             where customer_id=p_customer and status in('paid','company')
               and ((p_charge is not null and charge_id=p_charge)
                 or (p_store is not null and store_order_id=p_store)
                 or (p_envelope is not null and envelope_order_id=p_envelope))) then
    return;
  end if;
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company')
   order by (consumed_at is not null),created_at
   limit 1 for update;
  if found and o.status in('due','reserved') then
    update public.shipment_freight_obligations
       set status='paid',paid_modality=coalesce(reserved_modality,p_modality),
           charge_id=p_charge,store_order_id=p_store,envelope_order_id=p_envelope,
           paid_at=coalesce(p_paid_at,now()),updated_at=now()
     where id=o.id;
    perform public.freight_bind_paid_to_exited_shipment(o.id);
    return;
  end if;
  if found then
    perform public.freight_record_duplicate_credit(
      p_customer,p_day,p_modality,p_charge,p_store,p_envelope);
    return;
  end if;
  if public.freight_dispatchable_count(p_customer,p_day)=0
     and not exists(select 1 from public.shipments s
                     where s.customer_id=p_customer and s.batch_date=p_day
                       and s.status in('released','posted','delivered')
                       and not exists(select 1 from public.shipment_freight_obligations x
                                       where x.consumed_shipment_id=s.id)) then
    perform public.freight_record_duplicate_credit(
      p_customer,p_day,p_modality,p_charge,p_store,p_envelope);
    return;
  end if;
  insert into public.shipment_freight_obligations(
    customer_id,shipping_date,status,origin_modality,paid_modality,
    charge_id,store_order_id,envelope_order_id,paid_at)
  values(p_customer,p_day,'paid',p_modality,p_modality,
    p_charge,p_store,p_envelope,coalesce(p_paid_at,now()))
  returning * into o;
  perform public.freight_bind_paid_to_exited_shipment(o.id);
end $$;
revoke all on function public.freight_settle_paid_source(uuid,date,text,timestamptz,uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.freight_settle_paid_source(uuid,date,text,timestamptz,uuid,uuid,uuid)
  to service_role;

-- Estorno/expiracao/cancelamento da fonte: desfaz so o que ela amarrou.
-- Credito dela some; obrigacao paga dela promove outro credito ou
-- volta devido (com mercadoria) / cancela (orfa); reservada idem.
create or replace function public.freight_reverse_source(
  p_customer uuid,
  p_charge uuid default null,p_store uuid default null,p_envelope uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype;
        c public.shipment_freight_credits%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  update public.shipment_freight_credits
     set status='cancelled',applied_obligation_id=null,updated_at=now()
   where customer_id=p_customer and status in('available','applied')
     and ((p_charge is not null and charge_id=p_charge)
       or (p_store is not null and store_order_id=p_store)
       or (p_envelope is not null and envelope_order_id=p_envelope));
  for o in
    select * from public.shipment_freight_obligations
     where customer_id=p_customer and status in('paid','reserved')
       and ((p_charge is not null and charge_id=p_charge)
         or (p_store is not null and store_order_id=p_store)
         or (p_envelope is not null and envelope_order_id=p_envelope))
     for update
  loop
    if o.status='paid' then
      select * into c from public.shipment_freight_credits
       where customer_id=p_customer and status='available'
       order by created_at limit 1 for update;
      if found then
        update public.shipment_freight_obligations
           set paid_modality=c.origin_modality,charge_id=c.charge_id,
               store_order_id=c.store_order_id,envelope_order_id=c.envelope_order_id,
               updated_at=now(),
               reason='Fonte estornada: frete assumido por credito duplicado.'
         where id=o.id;
        update public.shipment_freight_credits
           set status='applied',applied_obligation_id=o.id,updated_at=now()
         where id=c.id;
        continue;
      end if;
    end if;
    if public.freight_dispatchable_count(p_customer,o.shipping_date)>0
       or o.consumed_at is not null then
      update public.shipment_freight_obligations
         set status='due',reserved_modality=null,paid_modality=null,
             charge_id=null,store_order_id=null,envelope_order_id=null,
             paid_at=null,updated_at=now(),
             reason='Fonte do frete estornada/expirada: frete devido novamente.'
       where id=o.id;
    else
      update public.shipment_freight_obligations
         set status='cancelled',reserved_modality=null,paid_modality=null,
             charge_id=null,store_order_id=null,envelope_order_id=null,
             paid_at=null,updated_at=now(),
             reason='Fonte do frete estornada/expirada e sem item despachavel na data.'
       where id=o.id;
    end if;
  end loop;
end $$;
revoke all on function public.freight_reverse_source(uuid,uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.freight_reverse_source(uuid,uuid,uuid,uuid)
  to service_role;

-- ------------------------------------------------------------------
-- 4) Sync das fontes (Pix/loja/pacotinho) sem sobrescrever amarra.
-- ------------------------------------------------------------------
create or replace function public.sync_freight_obligation_from_charge()
returns trigger language plpgsql security definer set search_path='' as $$
declare day date; modality text; v_any boolean:=false;
begin
  if coalesce(new.freight_amount,0)<=0 then return new; end if;
  if new.status='approved' then
    for day in
      select distinct f.shipping_date from public.charge_freight_items f
       where f.charge_id=new.id and f.shipping_date is not null
    loop
      v_any:=true;
      select case when origin_modality='raffle' then 'raffle' else 'auction' end
        into modality from public.shipment_freight_obligations
       where customer_id=new.customer_id and shipping_date=day
         and status in('due','reserved','paid','company')
       order by (consumed_at is not null),created_at limit 1;
      perform public.freight_settle_paid_source(
        new.customer_id,day,coalesce(modality,'auction'),new.paid_at,new.id,null,null);
    end loop;
    if not v_any then
      day:=public.charge_freight_shipping_date(new.id);
      if day is not null then
        perform public.freight_settle_paid_source(
          new.customer_id,day,'auction',new.paid_at,new.id,null,null);
      end if;
    end if;
  elsif new.status in('pending','in_process') then
    for day in
      select distinct f.shipping_date from public.charge_freight_items f
       where f.charge_id=new.id and f.shipping_date is not null
    loop
      v_any:=true;
      perform public.freight_obligation_reserve(new.customer_id,day,'auction',new.id,null,null);
    end loop;
    if not v_any then
      day:=public.charge_freight_shipping_date(new.id);
      if day is not null then
        perform public.freight_obligation_reserve(new.customer_id,day,'auction',new.id,null,null);
      end if;
    end if;
  else
    perform public.freight_reverse_source(new.customer_id,new.id,null,null);
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_charge()
  from public,anon,authenticated,service_role;
drop trigger if exists sync_freight_obligation_charge on public.charges;
create trigger sync_freight_obligation_charge
  after insert or update of status,freight_amount,freight_period,freight_shipping_date
  on public.charges
  for each row execute function public.sync_freight_obligation_from_charge();

create or replace function public.sync_freight_obligation_from_store()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if coalesce(new.freight_amount,0)<=0 or new.shipping_date is null then
    return new;
  end if;
  if new.payment_status='paid' then
    -- Adiamento parcial: a paga amarrada neste pedido fica na origem e
    -- o destino devido nao vira gratis; total move a obrigacao antes.
    if exists(select 1 from public.shipment_freight_obligations
               where store_order_id=new.id and status='paid'
                 and shipping_date<>new.shipping_date) then
      return new;
    end if;
    perform public.freight_settle_paid_source(
      new.customer_id,new.shipping_date,'store',new.paid_at,null,new.id,null);
  elsif new.payment_status in('creating','pending','partially_refunded','payment_review') then
    perform public.freight_obligation_reserve(
      new.customer_id,new.shipping_date,'store',null,new.id,null);
  else
    perform public.freight_reverse_source(new.customer_id,null,new.id,null);
    perform public.freight_cancel_orphan_due(new.customer_id,new.shipping_date,
      'Cancelada: pedido da loja cancelado/expirado sem item despachavel na data.');
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_store()
  from public,anon,authenticated,service_role;
drop trigger if exists sync_freight_obligation_store on public.store_orders;
create trigger sync_freight_obligation_store
  after insert or update of payment_status,freight_amount,shipping_date
  on public.store_orders
  for each row execute function public.sync_freight_obligation_from_store();

create or replace function public.sync_freight_obligation_from_envelope()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not (new.kind='freight' or coalesce(new.freight_cents,0)>0)
     or new.shipping_date is null then return new; end if;
  if new.status='paid' then
    if exists(select 1 from public.shipment_freight_obligations
               where envelope_order_id=new.id and status='paid'
                 and shipping_date<>new.shipping_date) then
      return new;
    end if;
    perform public.freight_settle_paid_source(
      new.customer_id,new.shipping_date,'envelope',new.paid_at,null,null,new.id);
  elsif new.status in('creating','pending','review') then
    perform public.freight_obligation_reserve(
      new.customer_id,new.shipping_date,'envelope',null,null,new.id);
  else
    perform public.freight_reverse_source(new.customer_id,null,null,new.id);
    perform public.freight_cancel_orphan_due(new.customer_id,new.shipping_date,
      'Cancelada: pedido de pacotinho cancelado/expirado sem item despachavel na data.');
  end if;
  return new;
end $$;
revoke all on function public.sync_freight_obligation_from_envelope()
  from public,anon,authenticated,service_role;
drop trigger if exists sync_freight_obligation_envelope on public.envelope_orders;
create trigger sync_freight_obligation_envelope
  after insert or update of status,freight_cents,shipping_date,kind
  on public.envelope_orders
  for each row execute function public.sync_freight_obligation_from_envelope();

-- Reservada: fonte aprovada destrava; morta, vencida ou sem fonte
-- volta devido com mercadoria e cancela orfa sem mercadoria.
create or replace function public.freight_obligation_sync(p_customer uuid,p_day date)
returns void language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; v_dead boolean;
begin
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day and status='reserved'
   for update;
  if not found then return; end if;
  if (o.charge_id is not null and exists(select 1 from public.charges c
        where c.id=o.charge_id and c.status='approved'))
     or (o.store_order_id is not null and exists(select 1 from public.store_orders s
        where s.id=o.store_order_id and s.payment_status='paid'))
     or (o.envelope_order_id is not null and exists(select 1 from public.envelope_orders e
        where e.id=o.envelope_order_id and e.status='paid')) then
    update public.shipment_freight_obligations
       set status='paid',paid_modality=coalesce(reserved_modality,origin_modality),
           paid_at=coalesce(paid_at,now()),updated_at=now()
     where id=o.id;
    perform public.freight_bind_paid_to_exited_shipment(o.id);
    return;
  end if;
  v_dead:=
    (o.charge_id is null and o.store_order_id is null and o.envelope_order_id is null)
    or (o.charge_id is not null and not exists(select 1 from public.charges c
          where c.id=o.charge_id and c.status in('pending','in_process')
            and (c.expires_at is null or c.expires_at>now())))
    or (o.store_order_id is not null and not exists(select 1 from public.store_orders s
          where s.id=o.store_order_id
            and s.payment_status in('creating','pending','partially_refunded','payment_review')
            and (s.expires_at is null or s.expires_at>now()
                 or s.payment_status in('partially_refunded','payment_review'))))
    or (o.envelope_order_id is not null and not exists(select 1 from public.envelope_orders e
          where e.id=o.envelope_order_id and e.status in('creating','pending','review')
            and (e.expires_at is null or e.expires_at>now() or e.status='review')));
  if v_dead then
    if public.freight_dispatchable_count(p_customer,p_day)>0 then
      update public.shipment_freight_obligations
         set status='due',reserved_modality=null,charge_id=null,
             store_order_id=null,envelope_order_id=null,updated_at=now(),
             reason='Reserva liberada: fonte expirada, cancelada ou ausente.'
       where id=o.id;
      perform public.freight_apply_available_credit(p_customer,p_day);
    else
      update public.shipment_freight_obligations
         set status='cancelled',reserved_modality=null,charge_id=null,
             store_order_id=null,envelope_order_id=null,updated_at=now(),
             reason='Cancelada: reserva sem fonte valida e sem item despachavel na data.'
       where id=o.id;
    end if;
  end if;
end $$;
revoke all on function public.freight_obligation_sync(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_obligation_sync(uuid,date)
  to service_role;

-- Sweep com chamador no cron diario: reservadas, devidos orfaos e
-- creditos disponiveis aplicados nos devidos existentes.
create or replace function public.freight_reserved_sweep()
returns integer language plpgsql security definer set search_path='' as $$
declare r record; n integer:=0;
begin
  for r in select customer_id,shipping_date from public.shipment_freight_obligations
            where status='reserved' loop
    perform public.freight_obligation_sync(r.customer_id,r.shipping_date);
    n:=n+1;
  end loop;
  for r in select customer_id,shipping_date from public.shipment_freight_obligations
            where status='due' loop
    n:=n+public.freight_cancel_orphan_due(r.customer_id,r.shipping_date);
    if public.freight_apply_available_credit(r.customer_id,r.shipping_date) then
      n:=n+1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.freight_reserved_sweep()
  from public,anon,authenticated;
grant execute on function public.freight_reserved_sweep() to service_role;

-- ------------------------------------------------------------------
-- 5) Reserva e cotacao enxergando a obrigacao viva e o credito.
-- ------------------------------------------------------------------
create or replace function public.freight_obligation_reserve(
  p_customer uuid,p_day date,p_modality text,
  p_charge uuid default null,p_store uuid default null,p_envelope uuid default null)
returns integer language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; q jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  perform public.freight_obligation_sync(p_customer,p_day);
  perform public.freight_apply_available_credit(p_customer,p_day);
  perform public.freight_materialize_legacy_credit(p_customer,p_day);
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company')
   order by (consumed_at is not null),created_at
   limit 1 for update;
  if found and o.status='due' then
    update public.shipment_freight_obligations
       set status='reserved',reserved_modality=p_modality,
           charge_id=p_charge,store_order_id=p_store,envelope_order_id=p_envelope,
           updated_at=now()
     where id=o.id;
    return 2000;
  end if;
  if found and o.status='reserved'
     and ((p_charge is not null and o.charge_id=p_charge)
       or (p_store is not null and o.store_order_id=p_store)
       or (p_envelope is not null and o.envelope_order_id=p_envelope)) then
    return 2000;
  end if;
  q:=public.freight_unified_quote(p_customer,p_day);
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company')
   order by (consumed_at is not null),created_at
   limit 1 for update;
  if found and o.status='due' then
    update public.shipment_freight_obligations
       set status='reserved',reserved_modality=p_modality,
           charge_id=p_charge,store_order_id=p_store,envelope_order_id=p_envelope,
           updated_at=now()
     where id=o.id;
    return 2000;
  end if;
  if q->>'status'<>'due' then return 0; end if;
  if found and o.consumed_at is not null then
    -- Item novo apos caixa postada: novo devido reservado da mesma data.
    insert into public.shipment_freight_obligations(
      customer_id,shipping_date,status,origin_modality,reserved_modality,
      charge_id,store_order_id,envelope_order_id)
    values(p_customer,p_day,'reserved',p_modality,p_modality,
      p_charge,p_store,p_envelope);
    return 2000;
  end if;
  if not found then
    insert into public.shipment_freight_obligations(
      customer_id,shipping_date,status,origin_modality,reserved_modality,
      charge_id,store_order_id,envelope_order_id)
    values(p_customer,p_day,'reserved',p_modality,p_modality,
      p_charge,p_store,p_envelope);
    return 2000;
  end if;
  return 0;
end $$;
revoke all on function public.freight_obligation_reserve(uuid,date,text,uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.freight_obligation_reserve(uuid,date,text,uuid,uuid,uuid)
  to service_role;

create or replace function public.freight_materialize_legacy_credit(
  p_customer uuid,p_day date)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_charge uuid; v_store uuid; v_envelope uuid;
        v_modality text; v_paid_at timestamptz;
begin
  if p_customer is null or p_day is null then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  if exists(select 1 from public.shipment_freight_obligations
             where customer_id=p_customer and shipping_date=p_day
               and (status='reserved'
                 or (status in('paid','company') and consumed_at is null))) then
    return true;
  end if;
  select f.charge_id into v_charge
    from public.available_shipment_freight(p_customer,p_day) f
   where not exists(select 1 from public.shipment_freight_obligations o
                     where o.charge_id=f.charge_id and o.status in('paid','company'))
     and not exists(select 1 from public.shipment_freight_credits c
                     where c.charge_id=f.charge_id and c.status in('available','applied'))
   limit 1;
  if v_charge is not null then
    v_modality:='auction';
    select paid_at into v_paid_at from public.charges where id=v_charge;
  else
    select f.order_id into v_store
      from public.available_store_freight(p_customer,p_day) f
     where not exists(select 1 from public.shipment_freight_obligations o
                       where o.store_order_id=f.order_id and o.status in('paid','company'))
       and not exists(select 1 from public.shipment_freight_credits c
                       where c.store_order_id=f.order_id and c.status in('available','applied'))
     limit 1;
    if v_store is not null then
      v_modality:='store';
      select paid_at into v_paid_at from public.store_orders where id=v_store;
    else
      select f.order_id into v_envelope
        from public.available_envelope_freight(p_customer,p_day) f
       where not exists(select 1 from public.shipment_freight_obligations o
                         where o.envelope_order_id=f.order_id and o.status in('paid','company'))
         and not exists(select 1 from public.shipment_freight_credits c
                         where c.envelope_order_id=f.order_id and c.status in('available','applied'))
       limit 1;
      if v_envelope is null then return false; end if;
      v_modality:='envelope';
      select created_at into v_paid_at from public.envelope_orders where id=v_envelope;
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
    'Credito de frete legado materializado pela cotacao.');
  return true;
end $$;
revoke all on function public.freight_materialize_legacy_credit(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_materialize_legacy_credit(uuid,date)
  to service_role;

create or replace function public.freight_unified_quote(p_customer uuid,p_day date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype;
begin
  perform public.freight_obligation_sync(p_customer,p_day);
  perform public.reconcile_freight_credit(p_customer,p_day);
  perform public.freight_apply_available_credit(p_customer,p_day);
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company')
   order by (consumed_at is not null),created_at
   limit 1;
  if found and o.consumed_at is null and o.status in('paid','company','reserved') then
    return jsonb_build_object('status',o.status,'amount_cents',0,
      'shipping_date',p_day,'origin_modality',o.origin_modality,
      'paid_modality',o.paid_modality,'reserved_modality',o.reserved_modality);
  end if;
  if public.freight_materialize_legacy_credit(p_customer,p_day) then
    select * into o from public.shipment_freight_obligations
     where customer_id=p_customer and shipping_date=p_day
       and status in('paid','company') and consumed_at is null
     order by created_at desc limit 1;
    if found then
      return jsonb_build_object('status',o.status,'amount_cents',0,
        'shipping_date',p_day,'origin_modality',o.origin_modality,
        'paid_modality',o.paid_modality);
    end if;
  end if;
  if exists(select 1 from public.charges c where c.customer_id=p_customer
       and c.freight_amount>0 and c.status in('pending','in_process')
       and (c.expires_at is null or c.expires_at>now())
       and public.charge_freight_shipping_date(c.id)=p_day)
     or exists(select 1 from public.store_orders s where s.customer_id=p_customer
       and s.freight_amount>0 and s.shipping_date=p_day
       and s.payment_status in('creating','pending','partially_refunded','payment_review'))
     or exists(select 1 from public.envelope_orders e where e.customer_id=p_customer
       and (e.kind='freight' or e.freight_cents>0) and e.shipping_date=p_day
       and e.status in('creating','pending','review')) then
    return jsonb_build_object('status','reserved','amount_cents',0,
      'shipping_date',p_day);
  end if;
  return jsonb_build_object('status','due','amount_cents',2000,
    'shipping_date',p_day,'origin_modality',o.origin_modality);
end $$;
revoke all on function public.freight_unified_quote(uuid,date)
  from public,anon,authenticated;
grant execute on function public.freight_unified_quote(uuid,date)
  to service_role;

-- Devido cobravel: lote elegivel na data ou devido com mercadoria
-- despachavel na data (rifa/pacotinho/loja). Orfao nunca gera Pix.
create or replace function public.get_due_freight_shipping_dates(p_customer uuid)
returns table(shipping_date date,first_lot_id uuid,freight_amount numeric)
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
     and public.freight_dispatchable_count(p_customer,o.shipping_date)>0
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
revoke all on function public.get_due_freight_shipping_dates(uuid)
  from public,anon,authenticated;
grant execute on function public.get_due_freight_shipping_dates(uuid)
  to service_role;

-- ------------------------------------------------------------------
-- 6) Adiamento: parcial cobra destino; total acompanha em qualquer
--    estado vivo (devido, reservada com Pix pendente, paga, empresa),
--    levando a data gravada na cobranca. Destino devido preexistente
--    nao recobra quem ja pagou/reservou na origem.
-- ------------------------------------------------------------------
create or replace function public.freight_move_charge_items(
  p_charge uuid,p_from date,p_to date)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_charge is null then return; end if;
  update public.charge_freight_items
     set shipping_date=p_to,freight_period=p_to-7
   where charge_id=p_charge and shipping_date=p_from;
  update public.charges c
     set freight_shipping_date=(select min(f.shipping_date)
                                  from public.charge_freight_items f
                                 where f.charge_id=c.id),
         freight_period=(select min(f.freight_period)
                           from public.charge_freight_items f
                          where f.charge_id=c.id)
   where c.id=p_charge
     and exists(select 1 from public.charge_freight_items f where f.charge_id=c.id);
end $$;
revoke all on function public.freight_move_charge_items(uuid,date,date)
  from public,anon,authenticated;
grant execute on function public.freight_move_charge_items(uuid,date,date)
  to service_role;

create or replace function public.freight_obligation_on_date_change(
  p_customer uuid,p_from date,p_to date,p_origin text)
returns void language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype;
        d public.shipment_freight_obligations%rowtype;
begin
  if p_customer is null or p_to is null then return; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  if p_from is null or p_from=p_to then
    perform public.freight_obligation_ensure(p_customer,p_to,p_origin);
    return;
  end if;
  if public.freight_dispatchable_count(p_customer,p_from)>0 then
    -- Parcial: origem fica, destino ganha a sua (paga/empresa/reservada
    -- do destino e respeitada pelo ensure).
    perform public.freight_obligation_ensure(p_customer,p_to,p_origin);
    perform public.freight_apply_available_credit(p_customer,p_to);
    return;
  end if;
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_from
     and status in('due','reserved','paid','company') and consumed_at is null
   order by created_at limit 1 for update;
  select * into d from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_to
     and status in('due','reserved','paid','company') and consumed_at is null
   order by created_at limit 1 for update;
  if not found then
    -- found refere-se ao destino; origem ausente tratado abaixo.
    null;
  end if;
  if o.id is null then
    perform public.freight_obligation_ensure(p_customer,p_to,p_origin);
    perform public.freight_apply_available_credit(p_customer,p_to);
    return;
  end if;
  if d.id is not null then
    if o.status='due' and d.status in('due','reserved','paid','company') then
      update public.shipment_freight_obligations
         set status='cancelled',updated_at=now(),
             reason='Cancelada: adiamento total para data que ja tem frete.'
       where id=o.id;
      return;
    end if;
    if o.status in('reserved','paid','company') and d.status='due' then
      update public.shipment_freight_obligations
         set status='cancelled',updated_at=now(),
             reason='Cancelada: adiamento total trouxe frete ja pago/reservado da origem.'
       where id=d.id;
      d.id:=null;
    else
      -- Ambos pagos/reservados/empresa: nao apaga dinheiro nem reserva;
      -- a excecao de credito/duplicidade e decisao manual.
      update public.shipment_freight_obligations
         set reason=coalesce(reason,'')||' Adiamento total com frete vivo nas duas datas: conferir credito.',
             updated_at=now()
       where id=d.id;
      return;
    end if;
  end if;
  update public.shipment_freight_obligations
     set shipping_date=p_to,updated_at=now() where id=o.id;
  perform public.freight_move_charge_items(o.charge_id,p_from,p_to);
end $$;
revoke all on function public.freight_obligation_on_date_change(uuid,date,date,text)
  from public,anon,authenticated;
grant execute on function public.freight_obligation_on_date_change(uuid,date,date,text)
  to service_role;

-- Rifa segue a mesma trava unica (antes tinha copia propria).
create or replace function public.ensure_raffle_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.source_kind<>'raffle' then return new; end if;
  if new.cancelled_at is not null then
    perform public.freight_cancel_orphan_due(new.customer_id,new.shipping_date,
      'Cancelada: premio de rifa cancelado sem item despachavel na data.');
    return new;
  end if;
  if new.shipping_date is null
     or (new.created_at at time zone 'America/Sao_Paulo')::date<date '2026-12-07' then
    return new;
  end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'raffle');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'raffle');
  end if;
  return new;
end $$;
revoke all on function public.ensure_raffle_freight_obligation()
  from public,anon,authenticated,service_role;
drop trigger if exists ensure_raffle_freight_obligation on public.logistics_pending;
create trigger ensure_raffle_freight_obligation
  after insert or update of shipping_date,cancelled_at on public.logistics_pending
  for each row execute function public.ensure_raffle_freight_obligation();

-- Lote: cancelado/postado/entregue fecha devido orfao; novo/troca de
-- data segue ensure/adiamento (inclui novo devido apos caixa postada).
create or replace function public.ensure_lot_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.shipping_date is null then return new; end if;
  if new.status in('cancelled','shipped','delivered') then
    perform public.freight_cancel_orphan_due(new.customer_id,new.shipping_date,
      'Cancelada: lote cancelado ou ja saiu sem item despachavel na data.');
    return new;
  end if;
  if new.status not in('pending_payment','paid')
     or (coalesce(new.arremate_value,0)<=0 and coalesce(new.voucher_amount,0)<=0) then
    return new;
  end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'auction');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'auction');
    perform public.freight_apply_available_credit(new.customer_id,new.shipping_date);
  end if;
  return new;
end $$;
revoke all on function public.ensure_lot_freight_obligation()
  from public,anon,authenticated,service_role;
drop trigger if exists ensure_lot_freight_obligation on public.lots;
create trigger ensure_lot_freight_obligation
  after insert or update of shipping_date,status on public.lots
  for each row execute function public.ensure_lot_freight_obligation();

-- Pacotinho fisico e cancelamento de qualquer pendencia logistica.
create or replace function public.ensure_envelope_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.cancelled_at is not null then
    perform public.freight_cancel_orphan_due(new.customer_id,new.shipping_date,
      'Cancelada: item cancelado sem item despachavel na data.');
    return new;
  end if;
  if new.source_kind<>'envelope' or new.shipping_date is null then
    return new;
  end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'envelope');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'envelope');
    perform public.freight_apply_available_credit(new.customer_id,new.shipping_date);
  end if;
  return new;
end $$;
revoke all on function public.ensure_envelope_freight_obligation()
  from public,anon,authenticated,service_role;
drop trigger if exists ensure_envelope_freight_obligation on public.logistics_pending;
create trigger ensure_envelope_freight_obligation
  after insert or update of shipping_date,cancelled_at on public.logistics_pending
  for each row execute function public.ensure_envelope_freight_obligation();

-- Loja: pedido nasce antes dos itens; o primeiro item fisico cria a
-- obrigacao e remover o ultimo fecha o devido orfao.
create or replace function public.ensure_store_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.shipping_date is null then return new; end if;
  if new.payment_status in('cancelled','expired','failed','refunded')
     or new.fulfillment_status='fulfilled' then
    perform public.freight_cancel_orphan_due(new.customer_id,new.shipping_date,
      'Cancelada: pedido da loja encerrado sem item despachavel na data.');
    return new;
  end if;
  if not exists(select 1 from public.store_order_items i
                 where i.order_id=new.id and i.delivery_kind='physical') then
    return new;
  end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'store');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'store');
    perform public.freight_apply_available_credit(new.customer_id,new.shipping_date);
  end if;
  return new;
end $$;
revoke all on function public.ensure_store_freight_obligation()
  from public,anon,authenticated,service_role;
drop trigger if exists ensure_store_freight_obligation on public.store_orders;
create trigger ensure_store_freight_obligation
  after insert or update of shipping_date,payment_status,fulfillment_status
  on public.store_orders
  for each row execute function public.ensure_store_freight_obligation();

create or replace function public.ensure_store_item_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
declare so public.store_orders%rowtype; v_order uuid;
begin
  v_order:=coalesce(new.order_id,old.order_id);
  select * into so from public.store_orders where id=v_order;
  if not found or so.shipping_date is null then return coalesce(new,old); end if;
  if so.payment_status in('cancelled','expired','failed','refunded')
     or so.fulfillment_status='fulfilled'
     or not exists(select 1 from public.store_order_items i
                    where i.order_id=so.id and i.delivery_kind='physical') then
    perform public.freight_cancel_orphan_due(so.customer_id,so.shipping_date,
      'Cancelada: pedido da loja sem item fisico despachavel na data.');
  else
    perform public.freight_obligation_ensure(so.customer_id,so.shipping_date,'store');
    perform public.freight_apply_available_credit(so.customer_id,so.shipping_date);
  end if;
  return coalesce(new,old);
end $$;
revoke all on function public.ensure_store_item_freight_obligation()
  from public,anon,authenticated,service_role;
drop trigger if exists ensure_store_item_freight_obligation on public.store_order_items;
create trigger ensure_store_item_freight_obligation
  after insert or update of delivery_kind,order_id or delete
  on public.store_order_items
  for each row execute function public.ensure_store_item_freight_obligation();

-- ------------------------------------------------------------------
-- 7) Consumo: duplicado explode no claim, antes do debito; revert e
--    cancelamento liberam; caixa postada nao muda de data nem cancela
--    depois de entregue.
-- ------------------------------------------------------------------
create or replace function public.record_freight_consumption(p_shipment uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; o public.shipment_freight_obligations%rowtype;
begin
  select * into s from public.shipments where id=p_shipment;
  if not found or s.status='cancelled' then return false; end if;
  select * into o from public.shipment_freight_obligations
   where customer_id=s.customer_id and shipping_date=s.batch_date
     and status in('paid','company')
     and (consumed_at is null or consumed_shipment_id=s.id)
   order by (consumed_shipment_id is distinct from s.id),created_at
   limit 1 for update;
  if not found then
    if exists(select 1 from public.shipment_freight_obligations x
               join public.shipments old on old.id=x.consumed_shipment_id
               where x.customer_id=s.customer_id
                 and x.shipping_date=s.batch_date
                 and x.status in('paid','company')
                 and x.consumed_shipment_id is not null
                 and x.consumed_shipment_id<>s.id
                 and old.status<>'cancelled') then
      raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
    end if;
    return false;
  end if;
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
      raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
    end if;
  elsif o.store_order_id is not null then
    insert into public.shipment_store_freight_usage(order_id,shipment_id,customer_id)
    values(o.store_order_id,s.id,s.customer_id)
    on conflict(order_id) do update set shipment_id=excluded.shipment_id
      where exists(select 1 from public.shipments old
                    where old.id=shipment_store_freight_usage.shipment_id
                      and old.status='cancelled');
    if not exists(select 1 from public.shipment_store_freight_usage
                   where order_id=o.store_order_id and shipment_id=s.id) then
      raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
    end if;
  elsif o.envelope_order_id is not null then
    update public.envelope_orders e set shipment_id=s.id
     where e.id=o.envelope_order_id
       and (e.shipment_id is null or e.shipment_id=s.id
            or exists(select 1 from public.shipments old
                       where old.id=e.shipment_id and old.status='cancelled'));
    if not exists(select 1 from public.envelope_orders
                   where id=o.envelope_order_id and shipment_id=s.id) then
      raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
    end if;
  end if;
  update public.shipment_freight_obligations
     set consumed_shipment_id=s.id,
         consumed_at=coalesce(consumed_at,now()),updated_at=now()
   where id=o.id;
  return true;
end $$;
revoke all on function public.record_freight_consumption(uuid)
  from public,anon,authenticated;
grant execute on function public.record_freight_consumption(uuid)
  to service_role;

create or replace function public.release_freight_consumption(p_shipment uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  delete from public.shipment_freight_usage where shipment_id=p_shipment;
  delete from public.shipment_store_freight_usage where shipment_id=p_shipment;
  update public.envelope_orders set shipment_id=null
   where shipment_id=p_shipment
     and id in(select envelope_order_id from public.shipment_freight_obligations
                where consumed_shipment_id=p_shipment
                  and envelope_order_id is not null);
  update public.shipment_freight_obligations
     set consumed_shipment_id=null,consumed_at=null,updated_at=now()
   where consumed_shipment_id=p_shipment;
end $$;
revoke all on function public.release_freight_consumption(uuid)
  from public,anon,authenticated;
grant execute on function public.release_freight_consumption(uuid)
  to service_role;

create or replace function public.release_freight_consumption(
  p_shipment uuid,p_actor uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_actor is not null then
    perform pg_catalog.set_config('app.actor_id',p_actor::text,true);
  end if;
  perform public.release_freight_consumption(p_shipment);
end $$;
revoke all on function public.release_freight_consumption(uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.release_freight_consumption(uuid,uuid)
  to service_role;

-- Claim chamado pelo app ANTES do checkout SuperFrete: valida e
-- consome; duplicado/devido explode sem debitar a carteira.
create or replace function public.claim_shipment_freight(p_shipment uuid)
returns void language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; q jsonb;
begin
  select * into s from public.shipments where id=p_shipment for update;
  if not found or s.status='cancelled' then
    raise exception 'Envio indisponivel.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.customer_id::text,0));
  q:=public.freight_unified_quote(s.customer_id,s.batch_date);
  if q->>'status'='paid' then
    if public.record_freight_consumption(s.id) then
      update public.shipments set freight_payer='customer' where id=s.id;
      return;
    end if;
    if s.status<>'pending' then raise exception 'Envio indisponivel.'; end if;
    perform public.claim_shipment_freight_before_unified(s.id);
    perform public.record_freight_consumption(s.id);
    return;
  end if;
  if q->>'status'='company' then
    perform public.record_freight_consumption(s.id);
    update public.shipments set freight_payer='company' where id=s.id;
    return;
  end if;
  if s.status<>'pending' then raise exception 'Envio indisponivel.'; end if;
  -- Devido/reservada com mercadoria nao emite; sem obrigacao viva a
  -- cadeia antiga decide (premio externo/reposicao por conta da casa).
  if exists(select 1 from public.shipment_freight_obligations
             where customer_id=s.customer_id and shipping_date=s.batch_date
               and status in('due','reserved')
               and public.freight_dispatchable_count(s.customer_id,s.batch_date)>0) then
    raise exception 'Nao e possivel emitir: ha frete pendente para este envio.';
  end if;
  perform public.claim_shipment_freight_before_unified(s.id);
  perform public.record_freight_consumption(s.id);
end $$;
revoke all on function public.claim_shipment_freight(uuid)
  from public,anon,authenticated;
grant execute on function public.claim_shipment_freight(uuid) to service_role;

create or replace function public.claim_shipment_freight(
  p_shipment uuid,p_actor uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_actor is not null then
    perform pg_catalog.set_config('app.actor_id',p_actor::text,true);
  end if;
  perform public.claim_shipment_freight(p_shipment);
end $$;
revoke all on function public.claim_shipment_freight(uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.claim_shipment_freight(uuid,uuid)
  to service_role;

-- Saida consome; troca de batch_date reconsome na data nova; revert
-- para pending (payShipment sem debito) libera o consumo preso.
create or replace function public.consume_freight_on_shipment_exit()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.batch_date is distinct from new.batch_date
     and new.status in('released','posted','delivered') then
    perform public.release_freight_consumption(new.id);
    perform public.record_freight_consumption(new.id);
    return new;
  end if;
  if tg_op='UPDATE' and old.status='released' and new.status='pending' then
    perform public.release_freight_consumption(new.id);
    return new;
  end if;
  if new.status in('released','posted','delivered')
     and (tg_op='INSERT' or old.status is distinct from new.status) then
    perform public.record_freight_consumption(new.id);
  end if;
  return new;
end $$;
revoke all on function public.consume_freight_on_shipment_exit()
  from public,anon,authenticated,service_role;
drop trigger if exists zz_consume_freight_on_exit on public.shipments;
create trigger zz_consume_freight_on_exit
  after insert or update of status,batch_date on public.shipments
  for each row execute function public.consume_freight_on_shipment_exit();

create or replace function public.release_freight_consumption_on_cancel()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='cancelled' and old.status is distinct from 'cancelled' then
    perform public.release_freight_consumption(new.id);
    update public.shipment_freight_obligations d
       set status='cancelled',updated_at=now(),
           reason='Cancelada: ja existe frete pago/empresa na data.'
     where d.customer_id=new.customer_id and d.shipping_date=new.batch_date
       and d.status='due'
       and exists(select 1 from public.shipment_freight_obligations p
                   where p.customer_id=d.customer_id
                     and p.shipping_date=d.shipping_date
                     and p.status in('paid','company') and p.consumed_at is null);
  end if;
  return new;
end $$;
revoke all on function public.release_freight_consumption_on_cancel()
  from public,anon,authenticated,service_role;
drop trigger if exists zz_release_freight_consumption on public.shipments;
create trigger zz_release_freight_consumption
  after update of status on public.shipments
  for each row execute function public.release_freight_consumption_on_cancel();

-- Historico nao se reescreve: caixa postada/entregue nao muda de data
-- e caixa entregue nao cancela (liberaria consumo e itens).
create or replace function public.guard_shipment_history()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.status='delivered' and new.status='cancelled' then
    raise exception 'Envio ja entregue nao pode ser cancelado.';
  end if;
  if old.status in('posted','delivered')
     and old.batch_date is distinct from new.batch_date then
    raise exception 'A data de envio de caixa postada nao pode ser alterada.';
  end if;
  return new;
end $$;
revoke all on function public.guard_shipment_history()
  from public,anon,authenticated,service_role;
drop trigger if exists guard_shipment_history on public.shipments;
create trigger guard_shipment_history
  before update of status,batch_date on public.shipments
  for each row execute function public.guard_shipment_history();

-- ------------------------------------------------------------------
-- 8) Excecoes visiveis (cron + tela de envios) e auditoria completa.
-- ------------------------------------------------------------------
create or replace function public.freight_exceptions(p_day date default null)
returns table(kind text,customer_id uuid,shipping_date date,detail text)
language sql stable security definer set search_path='' as $$
  select 'due_without_obligation',x.customer_id,x.shipping_date,
         'Item despachavel sem obrigacao viva na data'
    from (
      select customer_id,shipping_date from public.lots
       where status in('paid','pending_payment') and shipped_at is null
         and (arremate_value>0 or voucher_amount>0)
      union
      select customer_id,shipping_date from public.logistics_pending
       where cancelled_at is null and source_kind in('raffle','envelope')
      union
      select so.customer_id,so.shipping_date from public.store_orders so
       where so.payment_status='paid' and so.fulfillment_status<>'fulfilled'
         and exists(select 1 from public.store_order_items i
                     where i.order_id=so.id and i.delivery_kind='physical')
    ) x
   where x.shipping_date is not null
     and (p_day is null or x.shipping_date=p_day)
     and public.freight_dispatchable_count(x.customer_id,x.shipping_date)>0
     and not exists(select 1 from public.shipment_freight_obligations o
                     where o.customer_id=x.customer_id
                       and o.shipping_date=x.shipping_date
                       and (o.status in('due','reserved')
                         or (o.status in('paid','company') and o.consumed_at is null)))
  union all
  select 'obligation_without_item',o.customer_id,o.shipping_date,
         'Obrigacao '||o.status||' sem item despachavel na data'
    from public.shipment_freight_obligations o
   where o.status in('due','reserved')
     and (p_day is null or o.shipping_date=p_day)
     and public.freight_dispatchable_count(o.customer_id,o.shipping_date)=0
  union all
  select 'reserved_stuck',o.customer_id,o.shipping_date,
         'Reservada sem fonte, com fonte aprovada, morta ou vencida'
    from public.shipment_freight_obligations o
   where o.status='reserved'
     and (p_day is null or o.shipping_date=p_day)
     and ((o.charge_id is null and o.store_order_id is null and o.envelope_order_id is null)
       or (o.charge_id is not null and not exists(select 1 from public.charges c
            where c.id=o.charge_id and c.status in('pending','in_process')
              and (c.expires_at is null or c.expires_at>now())))
       or (o.store_order_id is not null and not exists(select 1 from public.store_orders s
            where s.id=o.store_order_id
              and s.payment_status in('creating','pending','partially_refunded','payment_review')
              and (s.expires_at is null or s.expires_at>now()
                   or s.payment_status in('partially_refunded','payment_review'))))
       or (o.envelope_order_id is not null and not exists(select 1 from public.envelope_orders e
            where e.id=o.envelope_order_id and e.status in('creating','pending','review')
              and (e.expires_at is null or e.expires_at>now() or e.status='review'))))
  union all
  select 'shipped_without_freight',s.customer_id,s.batch_date,
         'Caixa '||s.status||' sem consumo de frete pago/empresa'
    from public.shipments s
   where s.status in('released','posted','delivered')
     and (p_day is null or s.batch_date=p_day)
     and not exists(select 1 from public.shipment_freight_obligations o
                     where o.consumed_shipment_id=s.id)
  union all
  select 'item_after_shipment',x.customer_id,x.shipping_date,
         'Item despachavel na data de caixa ja postada: conferir novo frete'
    from (
      select customer_id,shipping_date from public.lots
       where status in('paid','pending_payment') and shipped_at is null
      union
      select customer_id,shipping_date from public.logistics_pending
       where cancelled_at is null
    ) x
   where x.shipping_date is not null
     and (p_day is null or x.shipping_date=p_day)
     and public.freight_dispatchable_count(x.customer_id,x.shipping_date)>0
     and exists(select 1 from public.shipment_freight_obligations o
                 join public.shipments s on s.id=o.consumed_shipment_id
                 where o.customer_id=x.customer_id
                   and o.shipping_date=x.shipping_date
                   and o.status in('paid','company')
                   and s.status in('posted','delivered'))
     and not exists(select 1 from public.shipment_freight_obligations o
                     where o.customer_id=x.customer_id
                       and o.shipping_date=x.shipping_date
                       and (o.status in('due','reserved')
                         or (o.status in('paid','company') and o.consumed_at is null)))
  union all
  select 'freight_credit_available',c.customer_id,c.origin_shipping_date,
         'Credito de frete pago a mais disponivel para o proximo envio'
    from public.shipment_freight_credits c
   where c.status='available'
     and (p_day is null or c.origin_shipping_date=p_day)
  union all
  select 'consumption_on_pending_label',o.customer_id,o.shipping_date,
         'Consumo preso em etiqueta pending de data passada'
    from public.shipment_freight_obligations o
    join public.shipments s on s.id=o.consumed_shipment_id
   where s.status='pending'
     and o.shipping_date<(now() at time zone 'America/Sao_Paulo')::date
     and (p_day is null or o.shipping_date=p_day)
  union all
  select 'cancelled_after_posted',s.customer_id,s.batch_date,
         'Caixa cancelada depois da postagem: conferir itens e frete'
    from public.shipments s
   where s.status='cancelled' and s.posted_at is not null
     and (p_day is null or s.batch_date=p_day)
  union all
  select case when o.status='company' then 'company_past_unconsumed'
              else 'paid_past_unconsumed' end,
         o.customer_id,o.shipping_date,
         'Frete '||o.status||' em data passada sem consumo registrado'
    from public.shipment_freight_obligations o
   where o.status in('paid','company') and o.consumed_at is null
     and o.shipping_date<(now() at time zone 'America/Sao_Paulo')::date
     and (p_day is null or o.shipping_date=p_day);
$$;
revoke all on function public.freight_exceptions(date)
  from public,anon,authenticated;
grant execute on function public.freight_exceptions(date) to service_role;

-- Ator: sessao, app.actor_id do servidor ou criador da fonte/caixa.
-- Reason so quando muda nesta operacao; caixa e fonte ficam gravadas.
create or replace function public.audit_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_actor uuid; v_setting text;
begin
  v_setting:=nullif(pg_catalog.current_setting('app.actor_id',true),'');
  if v_setting ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    v_actor:=v_setting::uuid;
  end if;
  v_actor:=coalesce(v_actor,auth.uid(),
    (select c.created_by from public.charges c
      where c.id=coalesce(new.charge_id,old.charge_id)),
    (select s.created_by from public.shipments s
      where s.id=coalesce(new.consumed_shipment_id,old.consumed_shipment_id)));
  insert into public.shipment_freight_obligation_audit(
    obligation_id,customer_id,action,old_status,new_status,
    old_shipping_date,new_shipping_date,actor,reason,
    shipment_id,charge_id,store_order_id,envelope_order_id)
  values(
    coalesce(new.id,old.id),coalesce(new.customer_id,old.customer_id),
    lower(tg_op),
    case when tg_op='INSERT' then null else old.status end,
    case when tg_op='DELETE' then null else new.status end,
    case when tg_op='INSERT' then null else old.shipping_date end,
    case when tg_op='DELETE' then null else new.shipping_date end,
    v_actor,
    case when tg_op='INSERT' then new.reason
         when tg_op='DELETE' then old.reason
         when new.reason is distinct from old.reason then new.reason
         else null end,
    coalesce(new.consumed_shipment_id,old.consumed_shipment_id),
    coalesce(new.charge_id,old.charge_id),
    coalesce(new.store_order_id,old.store_order_id),
    coalesce(new.envelope_order_id,old.envelope_order_id));
  return coalesce(new,old);
end $$;
revoke all on function public.audit_freight_obligation()
  from public,anon,authenticated,service_role;
drop trigger if exists audit_freight_obligation on public.shipment_freight_obligations;
create trigger audit_freight_obligation
  after insert or update or delete on public.shipment_freight_obligations
  for each row execute function public.audit_freight_obligation();

-- Fila enxerga a obrigacao viva (consumida antiga nao duplica linha).
create or replace function public.shipping_freight_states(p_customers uuid[],p_day date)
returns table(customer_id uuid,status text)
language sql stable security definer set search_path='' as $$
  select base.customer_id,
    case
      when o.status='company' then 'company'
      when o.status='paid' then 'paid'
      when o.status='reserved' then 'awaiting'
      when o.status='due' then 'due'
      else base.status end
  from public.shipping_freight_states_before_unified(p_customers,p_day) base
  left join lateral (
    select ob.status from public.shipment_freight_obligations ob
     where ob.customer_id=base.customer_id and ob.shipping_date=p_day
       and (ob.status in('due','reserved')
         or (ob.status in('paid','company') and ob.consumed_at is null))
     order by ob.created_at limit 1
  ) o on true;
$$;
revoke all on function public.shipping_freight_states(uuid[],date)
  from public,anon,authenticated;
grant execute on function public.shipping_freight_states(uuid[],date)
  to service_role;

-- Emissao bloqueia devido/reservada com mercadoria; orfao nao trava
-- caixa de premio externo e aparece nas excecoes para limpeza.
create or replace function public.assert_customer_shipping_ready_for_date(
  p_customer uuid,p_day date)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.assert_customer_shipping_ready_for_date_before_unified(p_customer,p_day);
  if exists(select 1 from public.shipment_freight_obligations
             where customer_id=p_customer and shipping_date=p_day
               and status in('due','reserved'))
     and public.freight_dispatchable_count(p_customer,p_day)>0 then
    raise exception 'Nao e possivel emitir: ha frete pendente para este envio.';
  end if;
end $$;
revoke all on function public.assert_customer_shipping_ready_for_date(uuid,date)
  from public,anon,authenticated;
grant execute on function public.assert_customer_shipping_ready_for_date(uuid,date)
  to service_role;


-- Liberacao pela empresa sobre a obrigacao viva da data; credito
-- disponivel cobre o devido antes de a empresa assumir.
create or replace function public.release_company_freight(
  p_customer uuid,p_day date,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; oid uuid;
begin
  if not public.has_staff_write() then
    raise exception 'Acesso negado.' using errcode='42501';
  end if;
  if p_customer is null or p_day is null or p_reason is null
     or char_length(btrim(p_reason)) not between 5 and 350 then
    raise exception 'Informe a data do envio e o motivo da liberacao.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
  if not exists(select 1 from public.customers where id=p_customer) then
    raise exception 'Cliente nao encontrado.';
  end if;
  perform public.freight_apply_available_credit(p_customer,p_day);
  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and (status in('due','reserved')
       or (status in('paid','company') and consumed_at is null))
   order by created_at limit 1 for update;
  if found and o.status='company' then return o.id; end if;
  if found and o.status='paid' then
    raise exception 'O frete deste envio ja esta pago. Nada foi alterado.';
  end if;
  if exists(select 1 from public.available_shipment_freight(p_customer,p_day))
     or exists(select 1 from public.available_store_freight(p_customer,p_day))
     or exists(select 1 from public.available_envelope_freight(p_customer,p_day)) then
    raise exception 'Este envio ja tem frete pago/credito disponivel. Nada foi alterado.';
  end if;
  if exists(select 1 from public.charges c
     where c.customer_id=p_customer and c.freight_amount>0
       and c.status in('pending','in_process')
       and (c.expires_at is null or c.expires_at>now())
       and public.charge_freight_shipping_date(c.id)=p_day)
     or exists(select 1 from public.store_orders s
     where s.customer_id=p_customer and s.freight_amount>0
       and s.shipping_date=p_day
       and s.payment_status in('creating','pending','partially_refunded','payment_review'))
     or exists(select 1 from public.envelope_orders e
     where e.customer_id=p_customer
       and (e.kind='freight' or e.freight_cents>0)
       and e.shipping_date=p_day
       and e.status in('creating','pending','review')) then
    raise exception 'Ha um Pix de frete em aberto para este envio. Confira ou cancele antes de liberar pela empresa.';
  end if;
  oid:=public.freight_obligation_ensure(p_customer,p_day,'external');
  update public.shipment_freight_obligations
     set status='company',reserved_modality=null,paid_modality=null,
         charge_id=null,store_order_id=null,envelope_order_id=null,
         paid_at=null,reason=btrim(p_reason),updated_at=now()
   where id=oid and status in('due','reserved');
  return oid;
end $$;
revoke all on function public.release_company_freight(uuid,date,text)
  from public,anon;
grant execute on function public.release_company_freight(uuid,date,text)
  to authenticated;


-- Reserva da cobranca le a modalidade da obrigacao viva da data.
create or replace function public.reserve_charge_freights(p_charge uuid,p_lots uuid[])
returns numeric language plpgsql security definer set search_path='' as $$
declare c public.charges%rowtype; f record; total numeric:=0; modality text;
begin
  select * into c from public.charges where id=p_charge for update;
  if not found or c.status<>'pending' then raise exception 'Cobranca indisponivel.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(c.customer_id::text,0));
  if exists(select 1 from public.charge_freight_items where charge_id=c.id) then
    return (select sum(freight_amount) from public.charge_freight_items where charge_id=c.id);
  end if;
  if exists(select 1 from public.lots where id=any(p_lots)
     and (customer_id<>c.customer_id or status<>'pending_payment')) then
    raise exception 'Revise os lotes do cliente.';
  end if;
  for f in select * from public.get_due_freight_shipping_dates(c.customer_id) loop
    if f.first_lot_id is not null
       and exists(select 1 from public.lots where id=f.first_lot_id and status='pending_payment')
       and not(f.first_lot_id=any(p_lots)) then
      raise exception 'Inclua todos os lotes pendentes no pagamento acumulado.';
    end if;
    select case when origin_modality='raffle' and f.first_lot_id is null
                then 'raffle' else 'auction' end
      into modality from public.shipment_freight_obligations
     where customer_id=c.customer_id and shipping_date=f.shipping_date
       and (status in('due','reserved')
         or (status in('paid','company') and consumed_at is null))
     order by created_at limit 1;
    modality:=coalesce(modality,'auction');
    if public.freight_obligation_reserve(c.customer_id,f.shipping_date,modality,c.id,null,null)=0 then
      continue;
    end if;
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
revoke all on function public.reserve_charge_freights(uuid,uuid[])
  from public,anon,authenticated;
grant execute on function public.reserve_charge_freights(uuid,uuid[])
  to service_role;

commit;
