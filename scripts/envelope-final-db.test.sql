begin;
do $$
declare cid uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); oid uuid; ref text; ids uuid[];
 owner_id uuid; before_count integer; first_result jsonb; values_json jsonb;
begin
 update public.envelope_settings set enabled=true,pilot_only=false where id=true;
 insert into public.customers(id,name,phone_e164) values(cid,'Final review fixture','+550000008801');
 oid:=public.create_envelope_order(cid,gen_random_uuid(),'lendas',3,'pack');
 select external_reference into ref from public.envelope_orders where id=oid;
 perform public.settle_envelope_payment(ref,'FINAL_REVIEW_PAYMENT',179.70,'paid',now());
 select array_agg(id order by sequence) into ids from public.envelope_units where order_id=oid;
 begin
  perform public.open_envelope_batch(cid,array[ids[1],outsider],array[1,2],array[1,2]);
  raise exception 'FAIL batch should reject missing unit';
 exception when others then
  if sqlerrm like 'FAIL%' then raise; end if;
 end;
 if exists(select 1 from public.envelope_units where order_id=oid and opened_at is not null) then raise exception 'FAIL partial batch commit'; end if;
 first_result:=public.open_envelope_batch(cid,ids,array[1,2,3],array[1,2,3]);
 if jsonb_array_length(first_result)<>3 then raise exception 'FAIL batch results'; end if;
 if first_result<>public.open_envelope_batch(cid,ids,array[999999,999999,999999],array[999999,999999,999999]) then raise exception 'FAIL reroll on recovery'; end if;
 if (select count(*) from public.logistics_pending where customer_id=cid)<>3 then raise exception 'FAIL duplicated logistics'; end if;
 select id into owner_id from public.admin_profiles where role='owner' limit 1;
 select count(*) into before_count from public.envelope_events where event='configuration_updated';
 values_json:=jsonb_build_object('enabled',false,'fee_percent',2);
 perform public.configure_envelopes_atomic(owner_id,null,values_json);
 if (select count(*) from public.envelope_events where event='configuration_updated')<>before_count+1 then raise exception 'FAIL missing audit'; end if;
 begin
  perform public.configure_envelopes_atomic(owner_id,'lendas','{"active":true,"price_cents":-1,"image":"/x","players":["Messi"],"chances":[25,25,25,25]}'::jsonb);
  raise exception 'FAIL invalid price accepted';
 exception when check_violation then null;
 end;
 if (select count(*) from public.envelope_events where event='configuration_updated')<>before_count+1 then raise exception 'FAIL invalid change audited'; end if;
 execute 'create function public.test_deny_envelope_audit() returns trigger language plpgsql as $fn$ begin raise exception ''audit unavailable''; end; $fn$';
 execute 'create trigger test_envelope_audit before insert on public.envelope_events for each row execute function public.test_deny_envelope_audit()';
 begin
   perform public.configure_envelopes_atomic(owner_id,null,'{"enabled":true,"fee_percent":3}'::jsonb);
   raise exception 'FAIL audit failure should reject config';
 exception when raise_exception then if sqlerrm<>'audit unavailable' then raise; end if;
 end;
 if (select enabled or fee_percent<>2 from public.envelope_settings where id=true) then raise exception 'FAIL config changed without audit'; end if;
 execute 'drop trigger test_envelope_audit on public.envelope_events';
 execute 'drop function public.test_deny_envelope_audit()';
 if has_function_privilege('authenticated','public.open_envelope_batch(uuid,uuid[],integer[],integer[])','execute')
 or has_function_privilege('anon','public.configure_envelopes_atomic(uuid,text,jsonb)','execute') then raise exception 'FAIL exposed admin function'; end if;
end; $$;
rollback;
