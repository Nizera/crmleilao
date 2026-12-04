begin;
do $$
declare c uuid:=gen_random_uuid(); other_customer uuid:=gen_random_uuid(); oid uuid; ref text; ids uuid[]; result jsonb; replay jsonb;
begin
 insert into public.customers(id,name,phone_e164) values(c,'Envelope rarity regression','+550000099901'),(other_customer,'Envelope ownership regression','+550000099902');
 update public.envelope_settings set enabled=true,pilot_only=false where id=true;
 oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'desafiante',4,'pack',3490);
 update public.envelope_orders set snapshot=jsonb_set(snapshot,'{chances}','[25,25,25,25]') where id=oid;
 select external_reference into ref from public.envelope_orders where id=oid;
 perform public.settle_envelope_payment(ref,'ORD_RARITY_REGRESSION',139.60,'paid',now());
 select array_agg(id order by sequence) into ids from public.envelope_units where order_id=oid;
 begin
  perform public.open_envelope_unit(other_customer,ids[1],0,0);
  raise exception 'FAIL cross-customer opening';
 exception when raise_exception then
  if sqlerrm='FAIL cross-customer opening' then raise; end if;
 end;
 result:=public.open_envelope_batch(c,ids,array[0,250000,500000,750000],array[0,0,0,0]);
 if result->0->>'rarity'<>U&'Lil\00E1s' or result->1->>'rarity'<>'Bronze'
 or result->2->>'rarity'<>'Prata' or result->3->>'rarity'<>'Dourada' then raise exception 'FAIL rarity distribution'; end if;
 replay:=public.open_envelope_batch(c,ids,array[999999,999999,999999,999999],array[1,1,1,1]);
 if result<>replay then raise exception 'FAIL reroll'; end if;
 if (select count(*) from public.logistics_pending where customer_id=c and source_kind='envelope')<>4 then raise exception 'FAIL duplicate rewards'; end if;
 if has_function_privilege('anon','public.open_envelope_unit(uuid,uuid,integer,integer)','EXECUTE')
 or has_function_privilege('authenticated','public.open_envelope_batch(uuid,uuid[],integer[],integer[])','EXECUTE') then raise exception 'FAIL public draw permissions'; end if;
end $$;
rollback;
