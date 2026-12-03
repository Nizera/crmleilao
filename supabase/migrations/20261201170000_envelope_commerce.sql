begin;

create table public.envelope_settings (
 id boolean primary key default true check(id), enabled boolean not null default false,
 fee_percent numeric(6,3) not null default 1 check(fee_percent between 0 and 100)
);
insert into public.envelope_settings(id) values(true);
create table public.envelope_catalog (
 id text primary key check(id in ('lendas','estrelas','desafiante')), name text not null,
 price_cents integer not null check(price_cents>0), image text not null,
 players jsonb not null check(jsonb_typeof(players)='array' and jsonb_array_length(players)>0),
 chances jsonb not null, active boolean not null default true, updated_at timestamptz not null default now(),
 check(jsonb_typeof(chances)='array' and jsonb_array_length(chances)=4),
 check((chances->>0)::numeric>=0 and (chances->>1)::numeric>=0 and (chances->>2)::numeric>=0 and (chances->>3)::numeric>=0),
 check((chances->>0)::numeric+(chances->>1)::numeric+(chances->>2)::numeric+(chances->>3)::numeric=100)
);
insert into public.envelope_catalog(id,name,price_cents,image,players,chances) values
('lendas','Lendas',5990,'/envelopes/envelope-lendas-named-v2.png','["Cristiano Ronaldo", "Lionel Messi", "Lamine Yamal", "Kylian Mbappé", "Erling Haaland", "Jude Bellingham", "Vinícius Júnior"]'::jsonb,'[45, 35, 14, 6]'::jsonb),
('estrelas','Estrelas',4490,'/envelopes/envelope-estrelas-named-v2.png','["Mohamed Salah", "Florian Wirtz", "Federico Valverde", "Achraf Hakimi", "Luis Díaz", "Luka Modrić", "Alphonso Davies"]'::jsonb,'[50, 33, 12, 5]'::jsonb),
('desafiante','Desafiante',3490,'/envelopes/envelope-desafiante-named-v2.png','["Heung-min Son", "Christian Pulisic", "Cody Gakpo", "Jérémy Doku", "Moisés Caicedo", "Raúl Jiménez"]'::jsonb,'[60, 30, 8, 2]'::jsonb);
create table public.envelope_orders (
 id uuid primary key default gen_random_uuid(), code text not null unique default ('PAC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
 customer_id uuid not null references public.customers(id), request_key uuid not null,
 kind text not null check(kind in('pack','freight')), catalog_id text references public.envelope_catalog(id),
 quantity integer not null check(quantity between 1 and 10), snapshot jsonb not null,
 amount_cents integer not null check(amount_cents>0), fee_percent numeric(6,3) not null,
 fee_cents integer not null default 0, refunded_cents integer not null default 0 check(refunded_cents>=0),
 status text not null default 'creating' check(status in('creating','pending','paid','cancelled','expired','failed','refunded','review')),
 external_reference text not null unique default ('pack_'||replace(gen_random_uuid()::text,'-','')),
 mp_order_id text unique, qr_code text, qr_code_base64 text, ticket_url text, expires_at timestamptz,
 shipping_date date not null, shipment_id uuid references public.shipments(id), paid_at timestamptz,
 created_at timestamptz not null default now(), pix_claimed_at timestamptz,
 unique(customer_id,request_key), check(kind='freight' or catalog_id is not null),
 check(kind<>'freight' or (quantity=1 and amount_cents=2000))
);
create index envelope_orders_customer_idx on public.envelope_orders(customer_id,created_at desc);
create index envelope_orders_reconcile_idx on public.envelope_orders(created_at) where status in('creating','pending','review');
create index envelope_orders_paid_idx on public.envelope_orders(paid_at) where status='paid';
create table public.envelope_units (
 id uuid primary key default gen_random_uuid(), order_id uuid not null references public.envelope_orders(id),
 customer_id uuid not null references public.customers(id), sequence integer not null,
 player text, rarity text check(rarity in('Lilás','Bronze','Prata','Dourada')),
 opened_at timestamptz, logistics_id uuid unique references public.logistics_pending(id),
 created_at timestamptz not null default now(), unique(order_id,sequence),
 check((opened_at is null and player is null and rarity is null and logistics_id is null) or
 (opened_at is not null and player is not null and rarity is not null and logistics_id is not null))
);
create index envelope_units_customer_idx on public.envelope_units(customer_id,created_at desc);
create table public.envelope_events (
 id bigint generated always as identity primary key, order_id uuid references public.envelope_orders(id),
 actor_id uuid, event text not null, detail jsonb not null default '{}', created_at timestamptz not null default now()
);
alter table public.logistics_pending drop constraint logistics_pending_source_kind_check;
alter table public.logistics_pending add constraint logistics_pending_source_kind_check check(source_kind in('replacement','raffle','envelope'));
alter table public.logistics_pending alter column created_by drop not null;

alter table public.envelope_catalog enable row level security;
alter table public.envelope_settings enable row level security;
alter table public.envelope_orders enable row level security;
alter table public.envelope_units enable row level security;
alter table public.envelope_events enable row level security;
revoke all on public.envelope_catalog,public.envelope_settings,public.envelope_orders,public.envelope_units,public.envelope_events from public,anon,authenticated;
grant all on public.envelope_catalog,public.envelope_settings,public.envelope_orders,public.envelope_units,public.envelope_events to service_role;
grant usage,select on sequence public.envelope_events_id_seq to service_role;
grant select on public.envelope_catalog,public.envelope_settings,public.envelope_orders,public.envelope_units,public.envelope_events to authenticated;
create policy envelope_catalog_read on public.envelope_catalog for select to authenticated using(true);
create policy envelope_settings_read on public.envelope_settings for select to authenticated using(true);
create policy envelope_orders_read on public.envelope_orders for select to authenticated using(public.is_admin() or customer_id in(select id from public.customers where auth_user_id=(select auth.uid())));
create policy envelope_units_read on public.envelope_units for select to authenticated using(public.is_admin() or customer_id in(select id from public.customers where auth_user_id=(select auth.uid())));
create policy envelope_events_read on public.envelope_events for select to authenticated using(public.is_admin());

create function public.envelope_freight_quote(p_customer uuid,p_day date) returns jsonb
language plpgsql security definer set search_path='' as $$
declare existing public.envelope_orders%rowtype;
begin
 if exists(select 1 from public.lots l where l.customer_id=p_customer and l.status in('paid','pending_payment')
 and l.shipping_date<=p_day and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id where sl.lot_id=l.id and s.status<>'cancelled'))
 or exists(select 1 from public.logistics_pending p join public.raffle_awards a on a.logistics_id=p.id join public.raffle_orders o on o.id=a.order_id
 where p.customer_id=p_customer and p.source_kind='raffle' and p.shipping_date<=p_day and p.cancelled_at is null and p.shipment_id is null and o.status='paid')
 then return jsonb_build_object('status','included','amount_cents',0,'shipping_date',p_day); end if;
 if exists(select 1 from public.available_shipment_freight(p_customer)) or exists(select 1 from public.available_store_freight(p_customer)) then
 return jsonb_build_object('status','paid','amount_cents',0,'shipping_date',p_day); end if;
 select * into existing from public.envelope_orders o where o.customer_id=p_customer and o.kind='freight' and o.status='paid'
 and (o.shipment_id is null or exists(select 1 from public.shipments s where s.id=o.shipment_id and s.status='cancelled')) order by o.created_at limit 1;
 if found then return jsonb_build_object('status','paid','amount_cents',0,'order_id',existing.id,'shipping_date',p_day); end if;
 if exists(select 1 from public.charges c where c.customer_id=p_customer and c.freight_amount>0 and c.status in('pending','in_process'))
 or exists(select 1 from public.store_orders o where o.customer_id=p_customer and o.freight_amount>0 and o.payment_status in('creating','pending') and o.shipment_id is null)
 then return jsonb_build_object('status','existing','amount_cents',0,'shipping_date',p_day); end if;
 select * into existing from public.envelope_orders where customer_id=p_customer and kind='freight' and status in('creating','pending','review') order by created_at limit 1;
 return jsonb_build_object('status',case when found then 'awaiting' else 'due' end,'amount_cents',2000,'order_id',existing.id,'shipping_date',p_day);
end; $$;

create function public.create_envelope_order(p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text default 'pack') returns uuid
language plpgsql security definer set search_path='' as $$
declare cfg public.envelope_catalog%rowtype; oid uuid; day date; quote jsonb; fees numeric;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select id into oid from public.envelope_orders where customer_id=p_customer and request_key=p_request;
 if found then return oid; end if;
 if p_kind='pack' and not (select enabled from public.envelope_settings where id=true) then raise exception 'Pacotinhos temporariamente indisponíveis.'; end if;
 if p_kind not in('pack','freight') or p_quantity not between 1 and 10 then raise exception 'Confira o pacote e a quantidade.'; end if;
 day:=public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date);
 select fee_percent into fees from public.envelope_settings where id=true;
 if p_kind='freight' then
  if not exists(select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where u.customer_id=p_customer and o.status='paid' and
   (u.logistics_id is null or exists(select 1 from public.logistics_pending p where p.id=u.logistics_id and p.shipment_id is null and p.cancelled_at is null))) then raise exception 'Não há pacotinhos aguardando envio.'; end if;
  quote:=public.envelope_freight_quote(p_customer,day);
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

create function public.claim_envelope_pix(p_order uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.envelope_orders set pix_claimed_at=now() where id=p_order and mp_order_id is null and status in('creating','pending') and (pix_claimed_at is null or pix_claimed_at<now()-interval '30 seconds');
 return found;
end; $$;

create function public.settle_envelope_payment(p_reference text,p_mp_id text,p_amount numeric,p_status text,p_paid_at timestamptz) returns void
language plpgsql security definer set search_path='' as $$
declare o public.envelope_orders%rowtype; cid uuid;
begin
 select customer_id into cid from public.envelope_orders where external_reference=p_reference;
 if not found then raise exception 'Pedido não encontrado.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(cid::text,0));
 select * into o from public.envelope_orders where external_reference=p_reference for update;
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
 -- A re-approved review releases only records without a label; no shipping history is rewritten.
 if p_status='paid' and o.status='review' then
  update public.logistics_pending p set cancelled_at=null where p.id in(select logistics_id from public.envelope_units where order_id=o.id) and p.shipment_id is null;
 end if;
 insert into public.envelope_events(order_id,event,detail) values(o.id,'payment_'||p_status,jsonb_build_object('provider_order',p_mp_id));
end; $$;

create function public.open_envelope_unit(p_customer uuid,p_unit uuid,p_roll integer,p_player_roll integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u public.envelope_units%rowtype; o public.envelope_orders%rowtype; reward_rarity text; reward_player text; cumulative numeric:=0; idx integer; lid uuid; players jsonb;
begin
 if p_roll not between 0 and 999999 or p_player_roll not between 0 and 999999 then raise exception 'Sorteio inválido.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select * into u from public.envelope_units where id=p_unit and customer_id=p_customer for update;
 if not found then raise exception 'Pacotinho não encontrado.'; end if;
 select * into o from public.envelope_orders where id=u.order_id for update;
 if o.status<>'paid' then raise exception 'O pagamento ainda não foi aprovado.'; end if;
 if u.opened_at is not null then return to_jsonb(u); end if;
 for idx in 0..3 loop
  cumulative:=cumulative+(o.snapshot->'chances'->>idx)::numeric;
  if p_roll<cumulative*10000 then reward_rarity:=(array['Lilás','Bronze','Prata','Dourada'])[idx+1]; exit; end if;
 end loop;
 players:=o.snapshot->'players'; reward_player:=players->>(floor(p_player_roll::numeric*jsonb_array_length(players)/1000000)::int);
 insert into public.logistics_pending(customer_id,title,quantity,reason,shipping_date,source_kind,shipping_declared_value)
 values(p_customer,reward_player||' · '||reward_rarity,1,'Pacotinho '||(o.snapshot->>'name')||' · Compra '||o.code,
 public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date),'envelope',(o.amount_cents::numeric/o.quantity)/100) returning id into lid;
 update public.envelope_units set player=reward_player,rarity=reward_rarity,opened_at=now(),logistics_id=lid where id=u.id returning * into u;
 insert into public.envelope_events(order_id,event,detail) values(o.id,'opened',jsonb_build_object('unit_id',u.id,'player',u.player,'rarity',u.rarity));
 return to_jsonb(u);
end; $$;

create function public.handle_envelope_logistics(p_id uuid,p_action text,p_day date default null) returns void
language plpgsql security definer set search_path='' as $$
declare p public.logistics_pending%rowtype;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 select * into p from public.logistics_pending where id=p_id and source_kind='envelope' for update;
 if not found or p.cancelled_at is not null then raise exception 'Figurinha indisponível.'; end if;
 if p.shipment_id is not null and p_action<>'box' then raise exception 'Cancele a etiqueta antes de alterar o item.'; end if;
 if p_action='box' then update public.logistics_pending set moved_at=coalesce(moved_at,now()),moved_by=coalesce(moved_by,auth.uid()) where id=p.id;
 elsif p_action='reopen' then update public.logistics_pending set moved_at=null,moved_by=null where id=p.id;
 elsif p_action='reschedule' and p_day is not null and extract(dow from p_day)=2 then update public.logistics_pending set shipping_date=p_day where id=p.id;
 else raise exception 'Ação inválida.'; end if;
end; $$;

-- All financial and draw mutations are server-only; logged-in clients can only read their own rows.
revoke all on function public.envelope_freight_quote(uuid,date),public.create_envelope_order(uuid,uuid,text,integer,text),public.claim_envelope_pix(uuid),public.settle_envelope_payment(text,text,numeric,text,timestamptz),public.open_envelope_unit(uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.envelope_freight_quote(uuid,date),public.create_envelope_order(uuid,uuid,text,integer,text),public.claim_envelope_pix(uuid),public.settle_envelope_payment(text,text,numeric,text,timestamptz),public.open_envelope_unit(uuid,uuid,integer,integer) to service_role;
revoke all on function public.handle_envelope_logistics(uuid,text,date) from public,anon;
grant execute on function public.handle_envelope_logistics(uuid,text,date) to authenticated;

-- Accept the same paid prize/replacement package already approved by freight validation.
CREATE OR REPLACE FUNCTION public.bind_store_orders_to_shipment_base(p_shipment uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 s public.shipments%rowtype;
 n integer;
begin
 select * into s
 from public.shipments
 where id=p_shipment
 for update;

 if not found or s.status<>'pending' then
  raise exception 'Envio indisponível.';
 end if;

 perform pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended(s.customer_id::text,0)
 );

 perform public.assert_customer_shipping_ready_for_date(
  s.customer_id,s.batch_date
 );

 perform public.assert_store_shipping_ready(
  s.customer_id,s.batch_date
 );

 perform o.id
 from public.store_orders o
 where o.customer_id=s.customer_id
 and o.payment_status='paid'
 and o.fulfillment_status<>'fulfilled'
 and o.shipment_id is null
 and o.created_at<(
  (s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'
 )
 order by o.id
 for update;

 if exists(
  select 1 from public.store_orders o
  where o.customer_id=s.customer_id
  and o.payment_status='paid'
  and o.fulfillment_status<>'fulfilled'
  and o.shipment_id is null
  and o.created_at<(
   (s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'
  )
  and public.store_shipment_declared_value(o.id,o.shipping_declared_value) is null
  and exists(
   select 1 from public.store_order_items i
   where i.order_id=o.id and i.delivery_kind='physical'
  )
 ) then
  raise exception 'Confira o valor declarado dos pedidos da loja.';
 end if;

 update public.store_orders o
 set shipment_id=s.id, shipping_declared_value=public.store_shipment_declared_value(o.id,o.shipping_declared_value), updated_at=now()
 where o.customer_id=s.customer_id
 and o.payment_status='paid'
 and o.fulfillment_status<>'fulfilled'
 and o.shipment_id is null
 and o.created_at<(
  (s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'
 )
 and exists(
  select 1 from public.store_order_items i
  where i.order_id=o.id and i.delivery_kind='physical'
 );

 get diagnostics n=row_count;

 if n=0
 and not exists(
  select 1 from public.shipment_lots sl
  join public.lots l on l.id=sl.lot_id
  where sl.shipment_id=s.id
  and l.customer_id=s.customer_id
  and l.status='paid'
 )
 and not public.raffle_only_package(
  s.customer_id,s.batch_date,s.id
 )
 and not public.is_company_prize_package(s.id)
 and not exists(select 1 from public.logistics_pending p join public.envelope_units u on u.logistics_id=p.id join public.envelope_orders o on o.id=u.order_id where p.customer_id=s.customer_id and p.shipping_date<=s.batch_date and p.cancelled_at is null and (p.shipment_id is null or p.shipment_id=s.id) and o.status='paid') then
  raise exception 'Nenhum lote, produto ou prêmio elegível disponível para envio.';
 end if;

 return n;
end;
$function$;

create function public.assert_envelope_shipping_ready(p_customer uuid,p_day date,p_shipment uuid default null) returns void
language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.logistics_pending p left join public.envelope_units u on u.logistics_id=p.id left join public.envelope_orders o on o.id=u.order_id
 where p.customer_id=p_customer and p.shipping_date<=p_day and p.source_kind='envelope' and (p.shipment_id=p_shipment or (p.shipment_id is null and p.cancelled_at is null))
 and (o.status is distinct from 'paid' or p.cancelled_at is not null or p.moved_at is null or p.shipping_declared_value<=0)) then
 raise exception 'Confira o pagamento e a separação das figurinhas dos pacotinhos antes de emitir.'; end if;
end; $$;

alter function public.validate_shipment_draft(uuid,date,jsonb) rename to validate_shipment_draft_before_envelopes;
create function public.validate_shipment_draft(p_customer uuid,p_day date,p_expected jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare quote jsonb;
begin
 perform public.assert_envelope_shipping_ready(p_customer,p_day);
 perform public.validate_shipment_draft_before_envelopes(p_customer,p_day,p_expected);
 if exists(select 1 from public.logistics_pending where customer_id=p_customer and source_kind='envelope' and shipping_date<=p_day and shipment_id is null and cancelled_at is null) then
  quote:=public.envelope_freight_quote(p_customer,p_day);
  if quote->>'status' in('due','awaiting','existing') then raise exception 'Confira o pagamento do frete dos pacotinhos antes de emitir.'; end if;
  if quote->>'status'='included' and jsonb_array_length(p_expected->'lots')=0 and not exists(select 1 from public.logistics_pending where customer_id=p_customer and source_kind='raffle' and shipping_date<=p_day and shipment_id is null and cancelled_at is null) then raise exception 'Inclua os lotes no envio conjunto ou confira o frete.'; end if;
 end if;
end; $$;

alter function public.bind_store_orders_to_shipment(uuid) rename to bind_store_orders_to_shipment_before_envelopes;
create function public.bind_store_orders_to_shipment(p_shipment uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype;
begin
 select * into s from public.shipments where id=p_shipment for update;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.customer_id::text,0));
 perform public.assert_envelope_shipping_ready(s.customer_id,s.batch_date,s.id);
 return public.bind_store_orders_to_shipment_before_envelopes(s.id);
end; $$;

alter function public.claim_shipment_freight(uuid) rename to claim_shipment_freight_before_envelopes;
create function public.claim_shipment_freight(p_shipment uuid) returns void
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
 if not exists(select 1 from public.shipment_lots where shipment_id=s.id)
 and not exists(select 1 from public.store_orders where customer_id=s.customer_id and payment_status='paid' and fulfillment_status<>'fulfilled' and (shipment_id=s.id or (s.content_snapshot is null and shipment_id is null and created_at<((s.batch_date+1)::timestamp at time zone 'America/Sao_Paulo'))))
 and exists(select 1 from public.logistics_pending p join public.raffle_awards a on a.logistics_id=p.id join public.raffle_orders o on o.id=a.order_id where p.customer_id=s.customer_id and p.source_kind='raffle' and p.cancelled_at is null and p.shipping_date<=s.batch_date and (p.shipment_id=s.id or (s.content_snapshot is null and p.shipment_id is null)) and o.status='paid') then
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

alter function public.assert_shipment_freight(uuid) rename to assert_shipment_freight_before_envelopes;
create function public.assert_shipment_freight(p_shipment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype;
begin
 select * into s from public.shipments where id=p_shipment;
 if not exists(select 1 from public.logistics_pending where shipment_id=s.id and source_kind='envelope') then
  perform public.assert_shipment_freight_before_envelopes(s.id); return;
 end if;
 perform public.assert_envelope_shipping_ready(s.customer_id,s.batch_date,s.id);
 perform public.assert_shipment_raffle_payments(s.id);
 if s.freight_payer='company' and not exists(select 1 from public.shipment_lots where shipment_id=s.id)
 and not exists(select 1 from public.store_orders where shipment_id=s.id)
 and exists(select 1 from public.logistics_pending where shipment_id=s.id and source_kind='raffle') then return; end if;
 if exists(select 1 from public.envelope_orders where shipment_id=s.id and kind='freight' and status='paid') then return; end if;
 perform public.assert_shipment_freight_before_envelopes(s.id);
end; $$;

revoke all on function public.assert_envelope_shipping_ready(uuid,date,uuid),public.validate_shipment_draft(uuid,date,jsonb),public.bind_store_orders_to_shipment(uuid),public.claim_shipment_freight(uuid),public.assert_shipment_freight(uuid) from public,anon,authenticated;
grant execute on function public.assert_envelope_shipping_ready(uuid,date,uuid),public.validate_shipment_draft(uuid,date,jsonb),public.bind_store_orders_to_shipment(uuid),public.claim_shipment_freight(uuid),public.assert_shipment_freight(uuid) to service_role;

create function public.envelope_dashboard(p_from date,p_to date) returns jsonb
language sql stable security definer set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents) filter(where kind='pack' and paid_at is not null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null),0),
 'freight_cents',coalesce(sum(amount_cents-refunded_cents) filter(where kind='freight' and paid_at is not null),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid'),0),
 'orders',count(*) filter(where kind='pack' and status='paid'),
 'review_cents',coalesce(sum(amount_cents) filter(where status='review' and paid_at is not null),0),
 'opened',(select count(*) from public.envelope_units where opened_at>=p_from::timestamp at time zone 'America/Sao_Paulo' and opened_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo'),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select rarity,count(*) quantity from public.envelope_units where opened_at>=p_from::timestamp at time zone 'America/Sao_Paulo' and opened_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo' group by rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from::timestamp at time zone 'America/Sao_Paulo' and coalesce(paid_at,created_at)<(p_to+1)::timestamp at time zone 'America/Sao_Paulo';
$$;
revoke all on function public.envelope_dashboard(date,date) from public,anon,authenticated;
grant execute on function public.envelope_dashboard(date,date) to service_role;


-- Helpers lock and revalidate each issue; the invoker has SELECT only on logistics. Uma transação para a seleção inteira. Mantém a separação independente da etiqueta
-- e reutiliza as validações de pagamento, estoque e propriedade existentes.
create or replace function public.move_report_items_to_boxes(p_lot_ids uuid[],p_issue_ids uuid[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare customer uuid; issue record; moved_lots integer:=0; moved_issues integer:=0;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 if p_lot_ids is null or p_issue_ids is null or cardinality(p_lot_ids)+cardinality(p_issue_ids) not between 1 and 100
  or array_position(p_lot_ids,null) is not null or array_position(p_issue_ids,null) is not null
  or cardinality(p_lot_ids)<>(select count(distinct x) from unnest(p_lot_ids) x)
  or cardinality(p_issue_ids)<>(select count(distinct x) from unnest(p_issue_ids) x) then raise exception 'Selecione de 1 a 100 itens diferentes.';end if;
 if (select count(*) from public.lots where id=any(p_lot_ids))<>cardinality(p_lot_ids)
  or (select count(*) from public.logistics_pending where id=any(p_issue_ids))<>cardinality(p_issue_ids) then raise exception 'Um item não foi encontrado. Atualize o relatório.';end if;
 for customer in select customer_id from public.lots where id=any(p_lot_ids)
  union select customer_id from public.logistics_pending where id=any(p_issue_ids) order by 1 loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(customer::text,0));
 end loop;
 if cardinality(p_lot_ids)>0 then moved_lots:=public.move_lots_to_customer_boxes(p_lot_ids);end if;
 for issue in select * from public.logistics_pending where id=any(p_issue_ids) order by customer_id,id loop
  if issue.source_kind='raffle' then
   -- Preserva qualquer valor já cadastrado; não solicita valor para separar.
   perform public.box_raffle_award(issue.id,coalesce(issue.shipping_declared_value,0));
  elsif issue.source_kind='envelope' then
   perform public.handle_envelope_logistics(issue.id,'box',null);
  elsif issue.source_kind='replacement' then
   perform public.handle_logistics_pending(issue.id,'box',null);
  else raise exception 'Tipo de item não disponível para separação.';end if;
  if issue.moved_at is null then moved_issues:=moved_issues+1;end if;
 end loop;
 return jsonb_build_object('lots',moved_lots,'logistics',moved_issues,'moved',moved_lots+moved_issues);
end; $$;
revoke all on function public.move_report_items_to_boxes(uuid[],uuid[]) from public,anon;
grant execute on function public.move_report_items_to_boxes(uuid[],uuid[]) to authenticated;

commit;
