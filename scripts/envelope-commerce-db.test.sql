-- Run in a single connection. All fixtures and settings are rolled back.
begin;
do $$
declare cid uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); request uuid:=gen_random_uuid();
 oid uuid; oid2 uuid; uid uuid; lid uuid; fid uuid; sid uuid; day date; ref text; reward jsonb; repeated jsonb; quote jsonb; admin_id uuid;
begin
 select id into admin_id from public.admin_profiles where role='owner' limit 1;
 perform set_config('request.jwt.claim.sub',admin_id::text,true);
 insert into public.customers(id,name,phone_e164) values(cid,'Envelope transaction audit','+550000000001'),(other,'Envelope ownership audit','+550000000002');
 update public.envelope_settings set enabled=true where id=true;
 day:=public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date);
 oid:=public.create_envelope_order(cid,request,'lendas',3,'pack');
 if oid<>public.create_envelope_order(cid,request,'lendas',3,'pack') then raise exception 'FAIL duplicate purchase'; end if;
 if (select amount_cents from public.envelope_orders where id=oid)<>17970 then raise exception 'FAIL server price'; end if;
 if exists(select 1 from public.envelope_units where order_id=oid) then raise exception 'FAIL unpaid entitlement'; end if;
 if not public.claim_envelope_pix(oid) or public.claim_envelope_pix(oid) then raise exception 'FAIL pix lease'; end if;
 select external_reference into ref from public.envelope_orders where id=oid;
 begin perform public.settle_envelope_payment(ref,'ORD_AUDIT_ONE',0.01,'paid',now());raise exception 'FAIL amount validation';exception when raise_exception then if sqlerrm='FAIL amount validation' then raise;end if; end;
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_ONE',179.70,'paid',now());
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_ONE',179.70,'paid',now());
 if (select count(*) from public.envelope_units where order_id=oid)<>3 then raise exception 'FAIL duplicate webhook'; end if;
 select id into uid from public.envelope_units where order_id=oid order by sequence limit 1;
 begin perform public.open_envelope_unit(other,uid,0,0);raise exception 'FAIL cross-customer opening';exception when raise_exception then if sqlerrm='FAIL cross-customer opening' then raise;end if;end;
 -- Editing catalog after payment must not change the purchased pool or shipping value.
 update public.envelope_catalog set price_cents=10000,players='["Lionel Messi"]' where id='lendas';
 reward:=public.open_envelope_unit(cid,uid,999999,0);
 if reward->>'player'<>'Cristiano Ronaldo' or reward->>'rarity'<>'Dourada' then raise exception 'FAIL snapshot draw'; end if;
 repeated:=public.open_envelope_unit(cid,uid,0,999999);
 if reward<>repeated then raise exception 'FAIL reroll'; end if;
 lid:=(reward->>'logistics_id')::uuid;
 if (select shipping_declared_value from public.logistics_pending where id=lid)<>59.90 then raise exception 'FAIL declared value'; end if;
 if (select moved_at from public.logistics_pending where id=lid) is not null then raise exception 'FAIL auto boxing'; end if;
 quote:=public.envelope_freight_quote(cid,day);
 if quote->>'status'<>'due' then raise exception 'FAIL standalone freight quote'; end if;
 fid:=public.create_envelope_order(cid,gen_random_uuid(),null,1,'freight');
 if fid<>public.create_envelope_order(cid,gen_random_uuid(),null,1,'freight') then raise exception 'FAIL freight duplicate'; end if;
 if (select amount_cents from public.envelope_orders where id=fid)<>2000 then raise exception 'FAIL fixed freight'; end if;
 select external_reference into ref from public.envelope_orders where id=fid;
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_FREIGHT',20,'paid',now());
 if public.envelope_freight_quote(cid,day)->>'status'<>'paid' then raise exception 'FAIL paid freight'; end if;
 perform public.assert_envelope_shipping_ready(cid,day);
 perform public.validate_shipment_draft(cid,day,jsonb_build_object('lots','[]'::jsonb,'store','[]'::jsonb,'logistics',jsonb_build_array(jsonb_build_object('id',lid,'value',59.90))));
 insert into public.shipments(customer_id,batch_date,volume,address,sf_order_id) values(cid,day,'{}','{}','audit_'||gen_random_uuid()::text) returning id into sid;
 perform public.claim_shipment_freight(sid);
 if (select shipment_id from public.envelope_orders where id=fid)<>sid then raise exception 'FAIL freight consumption'; end if;
 perform public.bind_shipment_contents(sid,jsonb_build_object('lots','[]'::jsonb,'store','[]'::jsonb,'logistics',jsonb_build_array(jsonb_build_object('id',lid,'value',59.90))));
 if (select shipment_id from public.logistics_pending where id=lid)<>sid then raise exception 'FAIL item binding'; end if;
 perform public.assert_shipment_freight(sid);
 if (select moved_at from public.logistics_pending where id=lid) is not null then raise exception 'FAIL label auto-boxing'; end if;
 perform public.handle_envelope_logistics(lid,'box',null);
 if (select moved_at from public.logistics_pending where id=lid) is null then raise exception 'FAIL boxing with active label'; end if;
 -- An unconsumed credit can be reused only after its previous label is cancelled.
 if public.envelope_freight_quote(cid,day)->>'status'='paid' then raise exception 'FAIL reused freight'; end if;
 update public.shipments set status='cancelled' where id=sid;
 if public.envelope_freight_quote(cid,day)->>'status'<>'paid' then raise exception 'FAIL cancelled label credit'; end if;
 -- Pending auction lots waive only the additional package fee; existing auction validation remains.
 insert into public.lots(customer_id,title,arremate_value,shipping_date) values(other,'Audit lot',60,day) returning id into oid2;
 if public.envelope_freight_quote(other,day)->>'status'<>'included' then raise exception 'FAIL auction combined freight'; end if;
 update public.lots set status='cancelled' where id=oid2;
 if public.envelope_freight_quote(other,day)->>'status'<>'due' then raise exception 'FAIL cancelled lot exemption'; end if;
 -- Refund invalidates unopened access and cancels unlabelled rewards without rewriting a label.
 select external_reference into ref from public.envelope_orders where id=oid;
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_ONE',179.70,'refunded',now());
 select id into uid from public.envelope_units where order_id=oid and opened_at is null limit 1;
 begin perform public.open_envelope_unit(cid,uid,0,0);raise exception 'FAIL refunded opening';exception when raise_exception then if sqlerrm='FAIL refunded opening' then raise;end if;end;
 if has_function_privilege('authenticated','public.open_envelope_unit(uuid,uuid,integer,integer)','EXECUTE') then raise exception 'FAIL client-controlled draw';end if;
 if has_function_privilege('anon','public.settle_envelope_payment(text,text,numeric,text,timestamptz)','EXECUTE') then raise exception 'FAIL public payment mutation';end if;
end $$;
rollback;
