begin;
do $$
declare ids uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()]; outsider uuid:=gen_random_uuid(); c uuid; oid uuid; unit_id uuid; ref text; access jsonb;
begin
  insert into public.customers(id,name,phone_e164) values
    (ids[1],'Pilot fixture A','+550000000101'),(ids[2],'Pilot fixture B','+550000000102'),
    (ids[3],'Pilot fixture C','+550000000103'),(outsider,'Outside pilot fixture','+550000000104');
  update public.envelope_settings set enabled=false,pilot_only=true;
  insert into public.envelope_pilot_customers(customer_id) select unnest(ids);
  foreach c in array ids loop
    access:=public.envelope_customer_access(c);
    if access->>'allowed'<>'true' or access->>'sales_enabled'<>'true' then raise exception 'FAIL pilot grant'; end if;
    oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'lendas',1,'pack',5990);
    if not exists(select 1 from public.envelope_orders where id=oid and customer_id=c and status='creating') then raise exception 'FAIL pilot checkout'; end if;
  end loop;
  if public.envelope_customer_access(outsider)->>'allowed'<>'false' then raise exception 'FAIL outside access'; end if;
  if public.envelope_customer_access(null)->>'allowed'<>'false' then raise exception 'FAIL null access'; end if;
  begin
    perform public.create_envelope_order(outsider,gen_random_uuid(),'lendas',1,'pack');
    raise exception 'FAIL outsider purchase';
  exception when raise_exception then if sqlerrm='FAIL outsider purchase' then raise; end if; end;
  begin
    perform public.create_envelope_order(outsider,gen_random_uuid(),null,1,'freight');
    raise exception 'FAIL outsider freight';
  exception when raise_exception then if sqlerrm='FAIL outsider freight' then raise; end if; end;
  begin
    perform public.open_envelope_unit(outsider,gen_random_uuid(),0,0);
    raise exception 'FAIL outsider opening';
  exception when raise_exception then if sqlerrm='FAIL outsider opening' then raise; end if; end;
  update public.envelope_settings set enabled=true;
  if public.envelope_customer_access(outsider)->>'sales_enabled'<>'false' then raise exception 'FAIL global switch bypassed pilot'; end if;
  select id,external_reference into oid,ref from public.envelope_orders where customer_id=ids[1] limit 1;
  perform public.settle_envelope_payment(ref,'ORD_PILOT_FIXTURE',59.90,'paid',now());
  select id into unit_id from public.envelope_units where order_id=oid limit 1;
  perform public.open_envelope_unit(ids[1],unit_id,0,0);
  if not exists(select 1 from public.envelope_units where id=unit_id and logistics_id is not null) then raise exception 'FAIL allowed opening'; end if;
  if has_function_privilege('authenticated','public.envelope_customer_access(uuid)','execute') then raise exception 'FAIL public access RPC'; end if;
  if has_table_privilege('authenticated','public.envelope_pilot_customers','select') then raise exception 'FAIL exposed pilot list'; end if;
  if has_function_privilege('authenticated','public.open_envelope_unit(uuid,uuid,integer,integer)','execute') then raise exception 'FAIL public draw'; end if;
  update public.envelope_settings set pilot_only=false,enabled=false;
  if public.envelope_customer_access(outsider)->>'allowed'<>'true' or public.envelope_customer_access(outsider)->>'sales_enabled'<>'false' then raise exception 'FAIL paused public mode'; end if;
  update public.envelope_settings set enabled=true;
  if public.envelope_customer_access(outsider)->>'sales_enabled'<>'true' then raise exception 'FAIL future public launch'; end if;
end $$;
rollback;
