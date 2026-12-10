-- Pacote prêmio (top 3 da noite e concessões administrativas): o pacote
-- aparece na separação/relatório (logistics_pending replacement, valor
-- zero) E na coleção/"para abrir" do cliente (envelope_units fechadas),
-- sem pedido pago, cobrança, Pix, frete novo ou figurinha inventada.
--
-- Restaura a concessão administrativa gratuita removida em
-- 20261205014632, agora vinculada ao item de separação: a concessão é um
-- envelope_orders kind='pack' com amount_cents=0, admin_grant_batch e
-- grant_logistics_id apontando para o PEN replacement. Abrir o pacote
-- reutiliza esse PEN (não cria segundo item de separação) e a figurinha
-- revelada fica na coleção com valor declarado zero.
begin;

alter table public.envelope_orders add column admin_grant_batch uuid;
alter table public.envelope_orders
  add column grant_logistics_id uuid references public.logistics_pending(id);
alter table public.envelope_orders drop constraint envelope_orders_amount_cents_check;
alter table public.envelope_orders add constraint envelope_orders_amount_cents_check check (
  (admin_grant_batch is null and grant_logistics_id is null and amount_cents > 0)
  or (admin_grant_batch is not null and grant_logistics_id is not null
    and kind = 'pack' and amount_cents = 0 and freight_cents = 0
    and status in ('paid', 'cancelled') and paid_at is not null
    and fee_percent = 0 and fee_cents = 0 and refunded_cents = 0
    and mp_order_id is null and qr_code is null and qr_code_base64 is null
    and ticket_url is null and external_reference like 'grant_%')
);
create unique index envelope_orders_admin_grant_batch_idx
  on public.envelope_orders(admin_grant_batch, customer_id, catalog_id)
  where admin_grant_batch is not null;
create unique index envelope_orders_grant_logistics_idx
  on public.envelope_orders(grant_logistics_id)
  where grant_logistics_id is not null;
comment on column public.envelope_orders.admin_grant_batch is
  'Concessão administrativa gratuita de pacotinho (prêmio). Sem pagamento, cobrança ou frete.';
comment on column public.envelope_orders.grant_logistics_id is
  'Item de separação (PEN replacement, valor zero) da concessão gratuita.';

-- Ao abrir, a unidade da concessão fica sem logistics_id próprio: a
-- separação é o PEN vinculado à concessão (grant_logistics_id no pedido),
-- sem segundo FK em envelope_units (embed antigo continua inequívoco).
alter table public.envelope_units drop constraint envelope_units_check;
alter table public.envelope_units add constraint envelope_units_check check (
  (opened_at is null and player is null and rarity is null and logistics_id is null)
  or (opened_at is not null and player is not null and rarity is not null)
);

-- Concessão gratuita auditável e idempotente. Somente service_role executa
-- (server action da equipe, que passa o ator owner/staff; ator nulo só em
-- reparo operacional via SQL). Com p_logistics, vincula ao PEN existente
-- sem duplicar separação nem mudar a data; sem p_logistics, cria o PEN
-- replacement e os pacotes para abrir na mesma transação.
create function public.grant_envelope_packs(
  p_actor uuid, p_request uuid, p_customer uuid, p_catalog text,
  p_quantity integer, p_shipping_date date, p_reason text,
  p_logistics uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  cfg public.envelope_catalog%rowtype;
  pen public.logistics_pending%rowtype;
  existing public.envelope_orders%rowtype;
  oid uuid; lid uuid; day date;
begin
  if p_actor is not null and not exists (
    select 1 from public.admin_profiles
    where id = p_actor and role in ('owner', 'staff'))
  then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if p_request is null or p_customer is null
     or p_quantity not between 1 and 10
     or length(btrim(coalesce(p_reason, ''))) not between 1 and 2000
  then raise exception 'Confira a concessão do pacote prêmio.'; end if;
  if not exists (select 1 from public.customers where id = p_customer)
  then raise exception 'Cliente não encontrado.'; end if;
  select * into cfg from public.envelope_catalog where id = p_catalog;
  if not found then raise exception 'Pacotinho não encontrado.'; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_customer::text, 0));

  -- Idempotência pela chave da solicitação e pelo PEN já concedido.
  select * into existing from public.envelope_orders
   where customer_id = p_customer and request_key = p_request;
  if found then
    if existing.admin_grant_batch is null
       or existing.catalog_id is distinct from p_catalog
       or existing.quantity <> p_quantity
       or (p_logistics is not null
           and existing.grant_logistics_id is distinct from p_logistics)
    then raise exception 'Solicitação já usada com outros dados.'; end if;
    return existing.id;
  end if;
  if p_logistics is not null then
    select * into existing from public.envelope_orders
     where grant_logistics_id = p_logistics;
    if found then
      if existing.customer_id <> p_customer
         or existing.catalog_id is distinct from p_catalog
         or existing.quantity <> p_quantity
      then raise exception 'Este item de separação já tem outra concessão vinculada.'; end if;
      return existing.id;
    end if;
  end if;

  if p_logistics is not null then
    select * into pen from public.logistics_pending where id = p_logistics for update;
    if not found then raise exception 'Item de separação não encontrado.'; end if;
    if pen.customer_id <> p_customer
       or pen.source_kind <> 'replacement'
       or pen.cancelled_at is not null
       or pen.shipping_declared_value <> 0
       or pen.quantity <> p_quantity
    then raise exception 'Confira o item de separação do prêmio antes de liberar os pacotes.'; end if;
    lid := pen.id; day := pen.shipping_date;
  else
    if p_shipping_date is null
    then raise exception 'Informe a data de envio do prêmio.'; end if;
    day := p_shipping_date;
    insert into public.logistics_pending(
      customer_id, title, quantity, reason, shipping_date, source_kind,
      shipping_declared_value, created_by)
    values (p_customer, 'Pacote ' || cfg.name, p_quantity, btrim(p_reason),
      day, 'replacement', 0, p_actor)
    returning id into lid;
    select * into pen from public.logistics_pending where id = lid;
  end if;

  insert into public.envelope_orders(
    customer_id, request_key, kind, catalog_id, quantity, snapshot,
    amount_cents, fee_percent, status, external_reference, shipping_date,
    paid_at, freight_cents, admin_grant_batch, grant_logistics_id)
  values (
    p_customer, p_request, 'pack', cfg.id, p_quantity,
    to_jsonb(cfg) || jsonb_build_object('price_cents', 0, 'admin_grant', true),
    0, 0, 'paid',
    'grant_' || replace(gen_random_uuid()::text, '-', ''),
    day, now(), 0, p_request, lid)
  returning id into oid;

  insert into public.envelope_units(order_id, customer_id, sequence)
  select oid, p_customer, x from generate_series(1, p_quantity) x;

  insert into public.envelope_events(order_id, actor_id, event, detail)
  values (oid, p_actor, 'admin_grant', jsonb_build_object(
    'catalog_id', cfg.id, 'quantity', p_quantity, 'reason', btrim(p_reason),
    'logistics_id', lid, 'logistics_code', pen.code,
    'shipping_date', day, 'amount_cents', 0));
  return oid;
end $$;
revoke all on function public.grant_envelope_packs(uuid, uuid, uuid, text, integer, date, text, uuid)
  from public, anon, authenticated;
grant execute on function public.grant_envelope_packs(uuid, uuid, uuid, text, integer, date, text, uuid)
  to service_role;

-- Abrir pacote prêmio revela a figurinha na coleção reutilizando o PEN do
-- prêmio: nenhum segundo item de separação, valor declarado zero.
create or replace function public.open_envelope_unit(p_customer uuid,p_unit uuid,p_roll integer,p_player_roll integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u public.envelope_units%rowtype; o public.envelope_orders%rowtype; reward_rarity text; reward_player text; cumulative numeric:=0; idx integer; lid uuid; players jsonb;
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
 insert into public.logistics_pending(customer_id,title,quantity,reason,shipping_date,source_kind,shipping_declared_value)
 values(p_customer,reward_player||' · '||reward_rarity,1,'Pacotinho '||(o.snapshot->>'name')||' · Compra '||o.code,
 public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date),'envelope',(o.amount_cents::numeric/o.quantity)/100) returning id into lid;
 update public.envelope_units set player=reward_player,rarity=reward_rarity,opened_at=now(),logistics_id=lid where id=u.id returning * into u;
 insert into public.envelope_events(order_id,event,detail) values(o.id,'opened',jsonb_build_object('unit_id',u.id,'player',u.player,'rarity',u.rarity));
 return to_jsonb(u);
end; $$;
revoke all on function public.open_envelope_unit(uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.open_envelope_unit(uuid,uuid,integer,integer) to service_role;

-- Concessão gratuita não é pagamento: webhook/liquidação nunca a altera.
create or replace function public.settle_envelope_payment(p_reference text,p_mp_id text,p_amount numeric,p_status text,p_paid_at timestamptz) returns void
language plpgsql security definer set search_path='' as $$
declare o public.envelope_orders%rowtype; cid uuid;
begin
 select customer_id into cid from public.envelope_orders where external_reference=p_reference;
 if not found then
    if exists(select 1 from public.envelope_events where event='test_purchase_removed'
      and detail->'order'->>'external_reference'=p_reference) then return; end if;
    raise exception 'Pedido não encontrado.';
   end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(cid::text,0));
 select * into o from public.envelope_orders where external_reference=p_reference for update;
 if o.admin_grant_batch is not null then raise exception 'Concessão gratuita não tem pagamento.'; end if;
 if round(p_amount*100)<>o.amount_cents or (o.mp_order_id is not null and o.mp_order_id<>p_mp_id) then raise exception 'Pagamento divergente.'; end if;
 if p_status not in('paid','cancelled','expired','failed','refunded','review') then raise exception 'Estado de pagamento inválido.'; end if;
 if o.status='refunded' or (o.status='paid' and p_status not in('refunded','review')) then return; end if;
 update public.envelope_orders set status=p_status,mp_order_id=p_mp_id,
 paid_at=case when p_status='paid' then coalesce(o.paid_at,p_paid_at,now()) else o.paid_at end,
 fee_cents=case when p_status='paid' then round(amount_cents*fee_percent/100)::int else fee_cents end,
 refunded_cents=case when p_status='refunded' then amount_cents else refunded_cents end where id=o.id;
 if p_status='paid' and o.kind='pack' then
  insert into public.envelope_units(order_id,customer_id,sequence) select o.id,o.customer_id,x from generate_series(1,o.quantity)x on conflict(order_id,sequence) do nothing;
 end if;
 if p_status in('refunded','review') then
  update public.logistics_pending p set cancelled_at=coalesce(cancelled_at,now()) where p.id in(select logistics_id from public.envelope_units where order_id=o.id) and p.shipment_id is null;
 end if;
 if p_status='paid' and o.status='review' then
  update public.logistics_pending p set cancelled_at=null where p.id in(select logistics_id from public.envelope_units where order_id=o.id) and p.shipment_id is null;
 end if;
 insert into public.envelope_events(order_id,event,detail) values(o.id,'payment_'||p_status,jsonb_build_object('provider_order',p_mp_id));
end; $$;
revoke all on function public.settle_envelope_payment(text,text,numeric,text,timestamptz) from public,anon,authenticated;
grant execute on function public.settle_envelope_payment(text,text,numeric,text,timestamptz) to service_role;

-- Pacote prêmio não gera frete: só pacotinho comprado habilita cobrança de
-- frete dos pacotinhos.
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
      where u.customer_id=p_customer and o.status='paid'
        and o.admin_grant_batch is null and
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

create or replace function public.create_envelope_freight_order(p_customer uuid, p_request uuid, p_day date) returns uuid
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
     where u.customer_id=p_customer and o.status='paid' and o.admin_grant_batch is null and u.logistics_id is null))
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

-- Dashboard de pacotinhos conta venda/abertura comprada; concessão
-- gratuita não infla vendido, pedidos, aberturas nem distribuição.
create or replace function public.envelope_dashboard_window(p_from timestamptz,p_to timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents-freight_cents) filter(where kind='pack' and paid_at is not null and admin_grant_batch is null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null and admin_grant_batch is null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null and admin_grant_batch is null),0),
 'freight_cents',coalesce(sum(amount_cents-fee_cents-refunded_cents) filter(where kind='freight' and paid_at is not null and status in('paid','refunded')),0)
   + coalesce(sum(freight_cents) filter(where kind='pack' and paid_at is not null and status in('paid','refunded')),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid' and admin_grant_batch is null),0),
 'orders',count(*) filter(where kind='pack' and status='paid' and admin_grant_batch is null),
 'review_cents',coalesce(sum(amount_cents-freight_cents) filter(where kind='pack' and status='review' and paid_at is not null),0),
 'opened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.admin_grant_batch is null and u.opened_at>=p_from and u.opened_at<p_to),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select u.rarity,count(*) quantity from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.admin_grant_batch is null and u.opened_at>=p_from and u.opened_at<p_to group by u.rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from and coalesce(paid_at,created_at)<p_to;
$$;
revoke all on function public.envelope_dashboard_window(timestamptz,timestamptz)
  from public,anon,authenticated;
grant execute on function public.envelope_dashboard_window(timestamptz,timestamptz)
  to service_role;

create or replace function public.envelope_dashboard(p_from date,p_to date)
returns jsonb language sql stable security definer set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents) filter(where kind='pack' and paid_at is not null and admin_grant_batch is null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null and admin_grant_batch is null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null and admin_grant_batch is null),0),
 'freight_cents',coalesce(sum(amount_cents-fee_cents-refunded_cents) filter(where kind='freight' and paid_at is not null),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid' and admin_grant_batch is null),0),
 'orders',count(*) filter(where kind='pack' and status='paid' and admin_grant_batch is null),
 'review_cents',coalesce(sum(amount_cents) filter(where status='review'),0),
 'opened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.admin_grant_batch is null and u.opened_at>=p_from::timestamp at time zone 'America/Sao_Paulo' and u.opened_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo'),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select u.rarity,count(*) quantity from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.admin_grant_batch is null and u.opened_at>=p_from::timestamp at time zone 'America/Sao_Paulo' and u.opened_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo' group by u.rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from::timestamp at time zone 'America/Sao_Paulo' and coalesce(paid_at,created_at)<(p_to+1)::timestamp at time zone 'America/Sao_Paulo';
$$;
revoke all on function public.envelope_dashboard(date,date)
  from public,anon,authenticated;
grant execute on function public.envelope_dashboard(date,date)
  to service_role;

-- Pendências: mostrar se o PEN já virou pacote para abrir na coleção.
create or replace view public.logistics_replacement_list with (security_invoker=true) as
select l.*, g.id as envelope_grant_order_id, g.catalog_id as envelope_grant_catalog_id
from public.logistics_pending_list l
join public.logistics_pending p on p.id=l.id
left join public.envelope_orders g on g.grant_logistics_id=l.id
where p.source_kind='replacement';
revoke all on public.logistics_replacement_list from public,anon,authenticated;
grant select on public.logistics_replacement_list to authenticated,service_role;

commit;
