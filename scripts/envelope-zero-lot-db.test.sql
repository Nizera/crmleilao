begin;
do $$
declare c uuid:=gen_random_uuid(); oid uuid; unit uuid; item uuid; lot uuid; sid uuid; day date; ref text; result jsonb;
begin
 insert into public.customers(id,name,phone_e164) values(c,'Envelope zero-lot audit','+550000000004');
 update public.envelope_settings set enabled=true where id=true;
 day:=public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date);
 oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'desafiante',1,'pack',3490);
 select external_reference into ref from public.envelope_orders where id=oid;
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_ZERO_LOT',34.90,'paid',now());
 select id into unit from public.envelope_units where order_id=oid limit 1;
 result:=public.open_envelope_unit(c,unit,0,0);item:=(result->>'logistics_id')::uuid;
 insert into public.lots(id,customer_id,title,arremate_value,shipping_date,status) values(gen_random_uuid(),c,'Prêmio externo de teste',0,day,'paid') returning id into lot;
 if public.envelope_freight_quote(c,day)->>'status'<>'included' then raise exception 'FAIL zero-lot quote';end if;
 perform public.validate_shipment_draft(c,day,jsonb_build_object('lots',jsonb_build_array(jsonb_build_object('id',lot,'value',0)),'store','[]'::jsonb,'logistics',jsonb_build_array(jsonb_build_object('id',item,'value',34.90))));
 insert into public.shipments(customer_id,batch_date,volume,address,sf_order_id) values(c,day,'{}','{}','audit_'||gen_random_uuid()::text) returning id into sid;
 insert into public.shipment_lots(shipment_id,lot_id) values(sid,lot);
 perform public.bind_shipment_contents(sid,jsonb_build_object('lots',jsonb_build_array(jsonb_build_object('id',lot,'value',0)),'store','[]'::jsonb,'logistics',jsonb_build_array(jsonb_build_object('id',item,'value',34.90))));
 if (select freight_payer from public.shipments where id=sid)<>'company' then raise exception 'FAIL zero-lot freight payer';end if;
 perform public.assert_shipment_freight(sid);
 if exists(select 1 from public.envelope_orders where customer_id=c and kind='freight') then raise exception 'FAIL charged extra freight for zero-lot';end if;
end $$;
rollback;
