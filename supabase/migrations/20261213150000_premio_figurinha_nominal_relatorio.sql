-- Pacote prêmio aberto: a separação/relatório mostra a figurinha nominal
-- (jogador · raridade), não só "Pacote Lendas/Estrelas/Desafiante".
--
-- Antes, abrir pacote prêmio reutilizava o PEN genérico da concessão
-- (quantidade = pacotes concedidos) e a figurinha revelada ficava sem
-- logistics_id: o SAC via "2 Pacote Lendas" e não sabia o que separar
-- (caso Cleber, Top 1 de 09/12: Mbappé Lilás + Messi Bronze).
--
-- Agora, ao abrir:
--   * ainda restam pacotes fechados: o PEN genérico passa a valer só os
--     fechados restantes e nasce um PEN nominal (quantidade 1, valor
--     zero, mesma data/motivo) vinculado à figurinha aberta;
--   * era o último fechado: o próprio PEN genérico vira o item nominal
--     da figurinha (mesmo código, quantidade 1), sem item duplicado.
-- Valor declarado continua zero e source_kind continua 'replacement',
-- então prêmio não gera frete nem financeiro. A migração também corrige
-- retroativamente concessões já abertas sem item nominal (Cleber),
-- de forma idempotente: figurinha já vinculada não é tocada.
begin;

create or replace function public.open_envelope_unit(p_customer uuid,p_unit uuid,p_roll integer,p_player_roll integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u public.envelope_units%rowtype; o public.envelope_orders%rowtype; pen public.logistics_pending%rowtype; reward_rarity text; reward_player text; cumulative numeric:=0; idx integer; lid uuid; players jsonb; remaining_closed integer;
begin
 if not coalesce((public.envelope_customer_access(p_customer)->>'allowed')::boolean,false) then raise exception 'Os pacotinhos ainda não estão disponíveis para sua conta.'; end if;
 if p_roll not between 0 and 999999 or p_player_roll not between 0 and 999999 then raise exception 'Sorteio inválido.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select * into u from public.envelope_units where id=p_unit and customer_id=p_customer for update;
 if not found then raise exception 'Pacotinho não encontrado.'; end if;
 select * into o from public.envelope_orders where id=u.order_id for update;
 if o.status<>'paid' then raise exception 'O pagamento ainda não foi aprovado.'; end if;
 if u.opened_at is not null then return to_jsonb(u); end if;
 if o.admin_grant_batch is not null then
  select * into pen from public.logistics_pending where id=o.grant_logistics_id for update;
  if not found or pen.cancelled_at is not null
  then raise exception 'Este prêmio foi cancelado na separação. Fale com a equipe.'; end if;
 end if;
 for idx in 0..3 loop
  cumulative:=cumulative+(o.snapshot->'chances'->>idx)::numeric;
  if p_roll<cumulative*10000 then reward_rarity:=(array['Lilás','Bronze','Prata','Dourada'])[idx+1]; exit; end if;
 end loop;
 players:=o.snapshot->'players'; reward_player:=players->>(floor(p_player_roll::numeric*jsonb_array_length(players)/1000000)::int);
 if o.admin_grant_batch is not null then
  select count(*) into remaining_closed from public.envelope_units
   where order_id=o.id and opened_at is null and id<>u.id;
  if remaining_closed=0 and not exists(
       select 1 from public.envelope_units
        where logistics_id=pen.id and id<>u.id) then
   -- Último pacote: o item genérico vira a figurinha nominal.
   update public.logistics_pending
      set title=reward_player||' · '||reward_rarity, quantity=1
    where id=pen.id;
   lid:=pen.id;
  else
   -- Ainda há pacote fechado (ou o PEN já é nominal de outra figurinha):
   -- genérico vale só os fechados restantes e a aberta ganha item próprio.
   if remaining_closed>0 then
    update public.logistics_pending set quantity=remaining_closed
     where id=pen.id;
   end if;
   insert into public.logistics_pending(
     customer_id,title,quantity,reason,shipping_date,moved_at,moved_by,
     shipment_id,source_kind,shipping_declared_value,created_by)
   values(p_customer,reward_player||' · '||reward_rarity,1,pen.reason,
     pen.shipping_date,pen.moved_at,pen.moved_by,pen.shipment_id,
     'replacement',0,pen.created_by)
   returning id into lid;
  end if;
  update public.envelope_units set player=reward_player,rarity=reward_rarity,opened_at=now(),logistics_id=lid
   where id=u.id returning * into u;
  insert into public.envelope_events(order_id,event,detail) values(o.id,'opened',jsonb_build_object('unit_id',u.id,'player',u.player,'rarity',u.rarity,'admin_grant',true,'logistics_id',lid,'grant_logistics_id',pen.id,'declared_value',0));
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

-- Correção retroativa: concessão já aberta sem item nominal ganha o item
-- da figurinha; o genérico só permanece pelos pacotes ainda fechados.
do $$
declare o public.envelope_orders%rowtype; pen public.logistics_pending%rowtype;
        unit public.envelope_units%rowtype; closed_count integer;
        reuse_generic boolean; lid uuid;
begin
 for o in select * from public.envelope_orders
           where admin_grant_batch is not null
             and grant_logistics_id is not null
           order by created_at loop
  select * into pen from public.logistics_pending
   where id=o.grant_logistics_id for update;
  if not found or pen.cancelled_at is not null
     or pen.title not like 'Pacote %' then continue; end if;
  if not exists(select 1 from public.envelope_units
                 where order_id=o.id and opened_at is not null
                   and logistics_id is null) then continue; end if;
  select count(*) into closed_count from public.envelope_units
   where order_id=o.id and opened_at is null;
  if closed_count>0 then
   update public.logistics_pending set quantity=closed_count
    where id=pen.id;
  end if;
  reuse_generic:=closed_count=0;
  for unit in select * from public.envelope_units
               where order_id=o.id and opened_at is not null
                 and logistics_id is null
               order by sequence loop
   if reuse_generic then
    update public.logistics_pending
       set title=unit.player||' · '||unit.rarity, quantity=1
     where id=pen.id;
    lid:=pen.id; reuse_generic:=false;
   else
    insert into public.logistics_pending(
      customer_id,title,quantity,reason,shipping_date,moved_at,moved_by,
      shipment_id,source_kind,shipping_declared_value,created_by)
    values(o.customer_id,unit.player||' · '||unit.rarity,1,pen.reason,
      pen.shipping_date,pen.moved_at,pen.moved_by,pen.shipment_id,
      'replacement',0,pen.created_by)
    returning id into lid;
   end if;
   update public.envelope_units set logistics_id=lid where id=unit.id;
   insert into public.envelope_events(order_id,event,detail)
   values(o.id,'prize_nominal_logistics',jsonb_build_object(
     'unit_id',unit.id,'player',unit.player,'rarity',unit.rarity,
     'logistics_id',lid,'grant_logistics_id',pen.id,'declared_value',0));
  end loop;
 end loop;
end $$;

commit;
