begin;

-- RELEASE_SQL_INSERTED_BY_RUNNER

do $test$
declare c uuid:=gen_random_uuid(); other_customer uuid:=gen_random_uuid(); oid uuid; ref text;
  ids uuid[]; unit_id uuid; reward jsonb; repeat_reward jsonb; amount numeric; player integer; rarity integer; n integer:=0; state text; before_logistics integer;
  rolls integer[]:=array[0,450000,800000,950000]; expected text[]:=array['Lilás','Bronze','Prata','Dourada'];
  players jsonb;
begin
  insert into public.customers(id,name,phone_e164) values(c,'Natal local audit','+550000088801'),(other_customer,'Natal other owner','+550000088802');
  insert into public.envelope_pilot_customers(customer_id) values(c);
  perform set_config('test.natal_allowed',c::text,true);
  perform set_config('test.natal_regular',other_customer::text,true);
  update public.envelope_settings set enabled=true,pilot_only=false where id=true;
  begin
    perform public.create_envelope_order_at_price(c,gen_random_uuid(),'natal',1,'pack',2500);
    raise exception 'FAIL inactive natal';
  exception when raise_exception then if sqlerrm='FAIL inactive natal' then raise;end if;end;
  update public.envelope_catalog set active=true where id='natal';
  begin
    perform public.create_envelope_order_at_price(other_customer,gen_random_uuid(),'natal',1,'pack',2500);
    raise exception 'FAIL regular natal purchase';
  exception when insufficient_privilege then null;end;
  begin
    perform public.create_envelope_order(other_customer,gen_random_uuid(),'natal',1,'pack');
    raise exception 'FAIL alternate purchase entry';
  exception when insufficient_privilege then null;end;
  perform public.create_envelope_order_at_price(other_customer,gen_random_uuid(),'lendas',1,'pack',5990);
  if (select count(*) from public.envelope_orders where customer_id=other_customer and catalog_id='lendas')<>1 then raise exception 'FAIL existing packs restricted';end if;
  select envelope_catalog.players into players from public.envelope_catalog where id='natal';
  begin
    perform public.create_envelope_order_at_price(c,gen_random_uuid(),'natal',1,'pack',1);
    raise exception 'FAIL forged price';
  exception when raise_exception then if sqlerrm='FAIL forged price' then raise;end if;end;
  for n in 1..8 loop
    oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'natal',10,'pack',2500);
    if exists(select 1 from public.envelope_units where order_id=oid) then raise exception 'FAIL unpaid units';end if;
    select external_reference,amount_cents::numeric/100 into ref,amount from public.envelope_orders where id=oid;
    perform public.settle_envelope_payment(ref,'ORD_NATAL_'||n,amount,'paid',now());
    perform public.settle_envelope_payment(ref,'ORD_NATAL_'||n,amount,'paid',now());
  end loop;
  select array_agg(id order by created_at,id) into ids from public.envelope_units where customer_id=c;
  if cardinality(ids)<>80 then raise exception 'FAIL idempotent paid issuance';end if;
  begin
    perform public.open_envelope_unit(other_customer,ids[1],0,0);raise exception 'FAIL other customer';
  exception when raise_exception then if sqlerrm='FAIL other customer' then raise;end if;end;
  select order_id into oid from public.envelope_units where id=ids[1];
  foreach state in array array['creating','pending','cancelled','expired','failed','refunded','review'] loop
    update public.envelope_orders set status=state where id=oid;
    begin
      perform public.open_envelope_unit(c,ids[1],0,0);raise exception 'FAIL unpaid opening';
    exception when raise_exception then if sqlerrm='FAIL unpaid opening' then raise;end if;end;
  end loop;
  update public.envelope_orders set status='paid' where id=oid;
  update public.envelope_catalog set players='["Changed after purchase"]',chances='[100,0,0,0]',card_back_image='/envelopes/card-back-v1.webp' where id='natal';
  n:=0;
  for rarity in 1..4 loop
    for player in 0..19 loop
      n:=n+1;unit_id:=ids[n];
      reward:=public.open_envelope_unit(c,unit_id,rolls[rarity],player*50000);
      if reward->>'player'<>players->>player or reward->>'rarity'<>expected[rarity] then raise exception 'FAIL frozen pool and rarity boundary';end if;
      repeat_reward:=public.open_envelope_unit(c,unit_id,999999,999999);
      if reward<>repeat_reward then raise exception 'FAIL reroll';end if;
    end loop;
  end loop;
  if exists(select 1 from public.envelope_orders where customer_id=c and snapshot->>'card_back_image'<>'/envelopes/card-back-natal-v1.webp') then raise exception 'FAIL frozen card back';end if;
  if has_function_privilege('authenticated','public.open_envelope_unit(uuid,uuid,integer,integer)','execute') then raise exception 'FAIL browser open privilege';end if;
  oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'natal',1,'pack',2500);
  select external_reference,amount_cents::numeric/100 into ref,amount from public.envelope_orders where id=oid;
  perform public.settle_envelope_payment(ref,'ORD_NATAL_REVOKED',amount,'paid',now());
  select id into unit_id from public.envelope_units where order_id=oid;
  delete from public.envelope_pilot_customers where customer_id=c;
  select count(*) into before_logistics from public.logistics_pending where customer_id=c;
  begin
    perform public.open_envelope_unit(c,unit_id,0,0);raise exception 'FAIL revoked pilot opening';
  exception when insufficient_privilege then null;end;
  if (select opened_at from public.envelope_units where id=unit_id) is not null or (select count(*) from public.logistics_pending where customer_id=c)<>before_logistics then raise exception 'FAIL revoked opening side effects';end if;
  insert into public.envelope_pilot_customers(customer_id) values(c);
end;
$test$;
select set_config('test.admin','false',true),set_config('test.customer',current_setting('test.natal_regular'),true);
set local role authenticated;
do $rls$
begin
  if exists(select 1 from public.envelope_catalog where id='natal') then raise exception 'FAIL regular catalog exposure';end if;
  if not exists(select 1 from public.envelope_catalog where id='lendas') then raise exception 'FAIL normal catalog hidden';end if;
  if public.envelope_catalog_self_access('natal') then raise exception 'FAIL self access';end if;
  if has_function_privilege('authenticated','public.envelope_catalog_customer_access(uuid,text)','execute') then raise exception 'FAIL arbitrary customer access lookup';end if;
end;
$rls$;
reset role;
select set_config('test.customer',current_setting('test.natal_allowed'),true);
set local role authenticated;
do $rls$
begin
  if not exists(select 1 from public.envelope_catalog where id='natal') then raise exception 'FAIL authorized catalog hidden';end if;
end;
$rls$;
reset role;
rollback;
