-- Titulo de lote cadastrado como "LOTE 1 - ..." duplicava com o numero que o
-- motor/tela poem na frente ("LOTE 01 - LOTE 1 - ...", "Lote 35 - LOTE 35 ...").
-- 1) Trigger tira o prefixo "Lote NN" (com ou sem separador) ao salvar o lote
--    da programacao, entao tela, manifesto e worker ja recebem limpo.
-- 2) import_agent_auction_lot passa a aceitar prefixo sem separador tambem.
create or replace function public.strip_lot_title_prefix()
returns trigger
language plpgsql
set search_path to ''
as $$
declare
  stripped text;
begin
  stripped := btrim(regexp_replace(coalesce(new.title,''), '^\s*lote\s*[0-9]+\s*([-–—:·]\s*)?', '', 'i'));
  if stripped <> '' then
    new.title := stripped;
  end if;
  return new;
end;
$$;

drop trigger if exists auction_program_lots_strip_title_prefix on public.auction_program_lots;
create trigger auction_program_lots_strip_title_prefix
before insert or update of title on public.auction_program_lots
for each row execute function public.strip_lot_title_prefix();

CREATE OR REPLACE FUNCTION public.import_agent_auction_lot(p_source text, p_payload jsonb, p_candidates text[], p_token text, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  entry public.agent_auction_lots%rowtype;
  client_id uuid;
  client_count integer;
  created_client boolean := false;
  registered_id uuid;
  registered_code text;
  auction_day date;
  shipping_day date;
  weekday integer;
  offset_days integer;
  lot_title text;
begin
  insert into public.agent_auction_lots(source_key,payload) values(p_source,p_payload)
    on conflict(source_key) do nothing;
  select * into entry from public.agent_auction_lots where source_key=p_source for update;
  if entry.lot_id is not null then
    select code into registered_code from public.lots where id=entry.lot_id;
    return jsonb_build_object('state','registered','lotId',entry.lot_id,'code',registered_code,'inviteToken',entry.invite_token);
  end if;
  update public.agent_auction_lots set payload=p_payload,updated_at=now() where source_key=p_source;
  if p_payload->>'status' <> 'closed' or p_payload->'winner' is null or p_payload->'winner'='null'::jsonb then
    return jsonb_build_object('state','synced');
  end if;
  if coalesce(cardinality(p_candidates),0)=0 then
    update public.agent_auction_lots set state='review' where source_key=p_source;
    return jsonb_build_object('state','review','reason','winner_identity');
  end if;
  if cardinality(p_candidates)>2 or exists(select 1 from unnest(p_candidates) phone where phone !~ '^\+55[1-9][0-9][0-9]{8,9}$') then
    raise exception 'Invalid customer phone candidates';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    (select min(phone) from unnest(p_candidates) phone),0));
  select count(*), (array_agg(id))[1] into client_count, client_id
    from public.customers where phone_e164=any(p_candidates);
  if client_count>1 then
    update public.agent_auction_lots set state='review' where source_key=p_source;
    return jsonb_build_object('state','review','reason','phone_conflict');
  end if;
  if client_id is null then
    insert into public.customers(phone_e164) values(p_candidates[1])
      on conflict(phone_e164) do nothing returning id into client_id;
    created_client := client_id is not null;
    if client_id is null then
      select id into client_id from public.customers where phone_e164=p_candidates[1];
    end if;
  end if;
  auction_day := ((p_payload->>'openedAt')::timestamptz at time zone 'America/Sao_Paulo')::date;
  select shipping_weekday into weekday from public.app_settings limit 1;
  weekday := coalesce(weekday,2);
  offset_days := (weekday-extract(dow from auction_day)::integer+7)%7;
  if offset_days=0 then offset_days:=7; end if;
  shipping_day := auction_day+offset_days;
  lot_title := trim(p_payload->>'title');
  if coalesce(p_payload->>'number','') ~ '^[0-9]+$' then
    lot_title := 'Lote ' || lpad((p_payload->>'number')::integer::text,2,'0') || ' - ' ||
      regexp_replace(lot_title,'^\s*lote\s*[0-9]+\s*([-–—:·]\s*)?','','i');
  end if;
  lot_title := left(lot_title,160);
  insert into public.lots(customer_id,title,description,images,arremate_value,status,auction_date,shipping_date)
    values(client_id,lot_title,nullif(p_payload->>'description',''),
      case when p_payload->>'imagePath' is null then '{}'::text[] else array[p_payload->>'imagePath'] end,
      ((p_payload->'winner'->>'cents')::numeric)/100,'pending_payment',auction_day,shipping_day)
    returning id,code into registered_id,registered_code;
  if created_client then
    insert into public.customer_invites(customer_id,token,token_hash,expires_at)
      values(client_id,p_token,p_token_hash,now()+interval '7 days');
  end if;
  update public.agent_auction_lots set lot_id=registered_id,customer_id=client_id,state='registered',
    invite_token=case when created_client then p_token end,updated_at=now() where source_key=p_source;
  return jsonb_build_object('state','registered','lotId',registered_id,'code',registered_code,
    'inviteToken',case when created_client then p_token end);
end $function$;
