-- Customer-scoped pilot. No personal identifiers are stored in repository source.
alter table public.envelope_settings add column if not exists pilot_only boolean not null default true;
create table public.envelope_pilot_customers (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  granted_at timestamptz not null default now()
);
alter table public.envelope_pilot_customers enable row level security;
revoke all on public.envelope_pilot_customers from public, anon, authenticated;
grant all on public.envelope_pilot_customers to service_role;

create or replace function public.envelope_customer_access(p_customer uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'allowed', p_customer is not null and (not s.pilot_only or exists(
      select 1 from public.envelope_pilot_customers p where p.customer_id=p_customer)),
    'sales_enabled', p_customer is not null and case when s.pilot_only then exists(
      select 1 from public.envelope_pilot_customers p where p.customer_id=p_customer) else s.enabled end,
    'pilot_only', s.pilot_only
  ) from public.envelope_settings s where s.id=true;
$$;
revoke all on function public.envelope_customer_access(uuid) from public, anon, authenticated;
grant execute on function public.envelope_customer_access(uuid) to service_role;


create or replace function public.create_envelope_order(p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text default 'pack') returns uuid
language plpgsql security definer set search_path='' as $$
declare cfg public.envelope_catalog%rowtype; oid uuid; day date; quote jsonb; fees numeric;
begin
 if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false) then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select id into oid from public.envelope_orders where customer_id=p_customer and request_key=p_request;
 if found then return oid; end if;
 if p_kind='pack' and not coalesce((public.envelope_customer_access(p_customer)->>'sales_enabled')::boolean,false) then raise exception 'Pacotinhos temporariamente indisponíveis.'; end if;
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

create or replace function public.create_envelope_order_at_price(p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text,p_expected_cents integer) returns uuid
language plpgsql security definer set search_path='' as $$
declare oid uuid; price integer;
begin
 if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false) then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select id into oid from public.envelope_orders where customer_id=p_customer and request_key=p_request;
 if found then return oid; end if;
 if p_kind='pack' then
  select price_cents into price from public.envelope_catalog where id=p_catalog and active for share;
  if not found or p_expected_cents is distinct from price then raise exception 'O preço do pacotinho mudou. Feche os detalhes e confira o preço atualizado antes de comprar.'; end if;
 end if;
 return public.create_envelope_order(p_customer,p_request,p_catalog,p_quantity,p_kind);
end; $$;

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
