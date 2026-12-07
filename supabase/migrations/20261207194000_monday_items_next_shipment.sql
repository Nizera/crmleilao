-- Item recebido/ganho na véspera do dia de envio (segunda, para envio na
-- terça) fica para o envio seguinte, seja lote, rifa ou pacotinho.
-- next_shipping_date continua apontando o lote corrente: na segunda, a
-- tela/emissão de terça segue em 08/12; só a elegibilidade do item muda.
begin;

create or replace function public.shipping_date_for_received_date(p_date date)
returns date language sql stable set search_path='' as $$
  select case
    when public.next_shipping_date(p_date) = p_date + 1
      then public.next_shipping_date(p_date) + 7
    else public.next_shipping_date(p_date)
  end;
$$;
comment on function public.shipping_date_for_received_date(date) is
  'Envio de item recebido na data: na véspera do dia de envio, pula para o envio seguinte.';

-- Lote sem data informada: elegibilidade pela data do leilão.
create or replace function public.lots_fill_shipping_date()
returns trigger
language plpgsql
set search_path=''
as $$
begin
  if new.shipping_date is null then
    new.shipping_date := public.shipping_date_for_received_date(new.auction_date);
  end if;
  return new;
end;
$$;
drop trigger if exists lots_fill_shipping_date on public.lots;
create trigger lots_fill_shipping_date
  before insert on public.lots
  for each row execute function public.lots_fill_shipping_date();

-- Prêmio de rifa sem data explícita da campanha: elegibilidade pela conquista.
create or replace function public.materialize_raffle_award(p_prize uuid,p_order uuid,p_number integer,p_note text default null,p_evidence text default null)
returns void language plpgsql security definer set search_path='' as $$
declare p public.raffle_prizes%rowtype; o public.raffle_orders%rowtype; c public.raffle_campaigns%rowtype; lid uuid;
begin
 select * into p from public.raffle_prizes where id=p_prize;
 select * into o from public.raffle_orders where id=p_order;
 select * into c from public.raffle_campaigns where id=p.campaign_id;
 if o.status<>'paid' or o.campaign_id<>p.campaign_id or not p_number=any(o.numbers) then raise exception 'Cota sem pagamento confirmado.'; end if;
 if exists(select 1 from public.raffle_awards where prize_id=p.id) then return; end if;
 -- Preserva a data explicita; sem ela aplica a elegibilidade do dia da conquista.
 insert into public.logistics_pending(customer_id,title,quantity,reason,shipping_date,created_by,source_kind)
 values(o.customer_id,left(p.title,160),1,'Rifa: '||c.title||' · Cota '||lpad(p_number::text,greatest(3,length((c.total_numbers-1)::text)),'0'),
 coalesce(c.shipping_date,public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date)),c.created_by,'raffle') returning id into lid;
 insert into public.raffle_awards(prize_id,campaign_id,order_id,customer_id,number,logistics_id,result_note,evidence_url)
 values(p.id,c.id,o.id,o.customer_id,p_number,lid,p_note,p_evidence);
end; $$;
revoke all on function public.materialize_raffle_award(uuid,uuid,integer,text,text) from public,anon,authenticated,service_role;

-- Frete dos pacotinhos: lote/prêmio que sai num lote anterior ao do item
-- (ex.: lote de terça com pacotinho aberto na segunda, envio seguinte) não
-- torna o frete "incluído" nesse envio posterior.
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

-- Compra/fretes de pacotinhos miram o envio do item: aberto na segunda vai
-- para o envio seguinte; item já elegível para terça continua em terça.
create or replace function public.create_envelope_order(p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text default 'pack') returns uuid
language plpgsql security definer set search_path='' as $$
declare cfg public.envelope_catalog%rowtype; oid uuid; day date; earliest date; quote jsonb; fees numeric;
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
  select min(p.shipping_date) into earliest from public.logistics_pending p
   where p.customer_id=p_customer and p.source_kind='envelope'
     and p.shipment_id is null and p.cancelled_at is null;
  day:=greatest(coalesce(earliest,day),
    public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date));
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

-- Abertura do pacotinho: elegibilidade pelo dia da abertura.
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
 public.shipping_date_for_received_date((now() at time zone 'America/Sao_Paulo')::date),'envelope',(o.amount_cents::numeric/o.quantity)/100) returning id into lid;
 update public.envelope_units set player=reward_player,rarity=reward_rarity,opened_at=now(),logistics_id=lid where id=u.id returning * into u;
 insert into public.envelope_events(order_id,event,detail) values(o.id,'opened',jsonb_build_object('unit_id',u.id,'player',u.player,'rarity',u.rarity));
 return to_jsonb(u);
end; $$;

revoke all on function public.envelope_freight_quote(uuid,date),public.create_envelope_order(uuid,uuid,text,integer,text),public.open_envelope_unit(uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.envelope_freight_quote(uuid,date),public.create_envelope_order(uuid,uuid,text,integer,text),public.open_envelope_unit(uuid,uuid,integer,integer) to service_role;

-- Reparo do caso de 07/12/2026 (segunda): itens ainda abertos que caíram no
-- envio de 08/12 vão para 15/12. Emitidos, cancelados, movidos/separados e
-- rifa com data explícita da campanha ficam como estão.
update public.logistics_pending p
set shipping_date=date '2026-12-15'
where p.source_kind in ('raffle','envelope')
  and (p.created_at at time zone 'America/Sao_Paulo')::date=date '2026-12-07'
  and p.shipping_date=date '2026-12-08'
  and p.cancelled_at is null
  and p.shipment_id is null
  and p.moved_at is null
  and (p.source_kind='envelope' or not exists(
    select 1 from public.raffle_awards a
    join public.raffle_campaigns c on c.id=a.campaign_id
    where a.logistics_id=p.id and c.shipping_date is not null));

update public.lots l
set shipping_date=date '2026-12-15'
where l.auction_date=date '2026-12-07'
  and l.shipping_date=date '2026-12-08'
  and l.moved_at is null
  and l.shipped_at is null
  and not exists(
    select 1 from public.shipment_lots sl
    join public.shipments s on s.id=sl.shipment_id
    where sl.lot_id=l.id and s.status<>'cancelled');

commit;
