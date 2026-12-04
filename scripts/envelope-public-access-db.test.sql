begin;
do $$
declare owner_id uuid; allowed_id uuid:=gen_random_uuid(); regular_id uuid:=gen_random_uuid(); audits integer;
begin
 select id into owner_id from public.admin_profiles where role='owner' limit 1;
 insert into public.customers(id,name,phone_e164) values
 (allowed_id,'Allowed access fixture','+550000009901'),(regular_id,'Regular access fixture','+550000009902');
 insert into public.envelope_pilot_customers(customer_id) values(allowed_id);
 update public.envelope_settings set enabled=false,pilot_only=true where id=true;
 select count(*) into audits from public.envelope_events where event='public_access_updated';
 perform public.set_envelope_public_access(owner_id,true);
 if public.envelope_customer_access(regular_id)->>'allowed'<>'true' then raise exception 'FAIL public access'; end if;
 if public.envelope_customer_access(allowed_id)->>'allowed'<>'true' then raise exception 'FAIL authorized access'; end if;
 if public.envelope_customer_access(null)->>'allowed'<>'false' then raise exception 'FAIL anonymous access'; end if;
 if (select enabled from public.envelope_settings where id=true) then raise exception 'FAIL sales changed'; end if;
 perform public.set_envelope_public_access(owner_id,false);
 if public.envelope_customer_access(regular_id)->>'allowed'<>'false' then raise exception 'FAIL restriction'; end if;
 if public.envelope_customer_access(allowed_id)->>'allowed'<>'true' then raise exception 'FAIL pilot lost'; end if;
 begin
  perform public.set_envelope_public_access(gen_random_uuid(),true);
  raise exception 'FAIL unauthorized toggle';
 exception when insufficient_privilege then null;
 end;
 if (select count(*) from public.envelope_events where event='public_access_updated')<>audits+2 then raise exception 'FAIL audit'; end if;
 if has_function_privilege('authenticated','public.set_envelope_public_access(uuid,boolean)','execute')
 or has_function_privilege('anon','public.set_envelope_public_access(uuid,boolean)','execute') then raise exception 'FAIL public toggle RPC'; end if;
end; $$;
rollback;
