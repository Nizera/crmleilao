begin;
do $$
declare c uuid:=gen_random_uuid(); actor uuid; camp uuid; ro uuid; prize uuid; raffle_item uuid; oid uuid; unit uuid; item uuid; sid uuid; day date; ref text; result jsonb;
begin
 select id into actor from public.admin_profiles where role='owner' limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 insert into public.customers(id,name,phone_e164) values(c,'Combined envelope audit','+550000000003');
 update public.envelope_settings set enabled=true where id=true;
 day:=public.next_shipping_date((now() at time zone 'America/Sao_Paulo')::date);
 oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'estrelas',2,'pack',4490);
 select external_reference into ref from public.envelope_orders where id=oid;
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_COMBINED',89.80,'paid',now());
 select id into unit from public.envelope_units where order_id=oid order by sequence limit 1;
 result:=public.open_envelope_unit(c,unit,0,0);item:=(result->>'logistics_id')::uuid;
 insert into public.raffle_campaigns(title,description,total_numbers,unit_price,selection_mode,draw_method,draw_rules,created_by,max_quantity)
 values('Auditoria','Regulamento descartável para testar a integração',10,10,'both','external','Apuração externa',actor,10) returning id into camp;
 insert into public.raffle_orders(campaign_id,customer_id,request_key,amount,numbers,status) values(camp,c,gen_random_uuid(),10,array[0],'paid') returning id into ro;
 insert into public.raffle_prizes(campaign_id,title,kind,number) values(camp,'Prêmio auditável','instant',0) returning id into prize;
 insert into public.logistics_pending(customer_id,title,reason,shipping_date,source_kind,shipping_declared_value,created_by)
 values(c,'Prêmio auditável','Teste descartável',day,'raffle',25,actor) returning id into raffle_item;
 insert into public.raffle_awards(prize_id,campaign_id,order_id,customer_id,number,logistics_id) values(prize,camp,ro,c,0,raffle_item);
 if public.envelope_freight_quote(c,day)->>'status'<>'included' then raise exception 'FAIL combined raffle quote';end if;
 begin perform public.create_envelope_order(c,gen_random_uuid(),null,1,'freight');raise exception 'FAIL duplicate freight for raffle';exception when raise_exception then if sqlerrm='FAIL duplicate freight for raffle' then raise;end if;end;
 perform public.validate_shipment_draft(c,day,jsonb_build_object('lots','[]'::jsonb,'store','[]'::jsonb,'logistics',jsonb_build_array(jsonb_build_object('id',item,'value',44.90),jsonb_build_object('id',raffle_item,'value',25))));
 insert into public.shipments(customer_id,batch_date,volume,address,sf_order_id) values(c,day,'{}','{}','audit_'||gen_random_uuid()::text) returning id into sid;
 perform public.bind_shipment_contents(sid,jsonb_build_object('lots','[]'::jsonb,'store','[]'::jsonb,'logistics',jsonb_build_array(jsonb_build_object('id',item,'value',44.90),jsonb_build_object('id',raffle_item,'value',25))));
 if (select freight_payer from public.shipments where id=sid)<>'company' then raise exception 'FAIL company combined freight';end if;
 perform public.assert_shipment_freight(sid);
 if exists(select 1 from public.logistics_pending where id in(item,raffle_item) and moved_at is not null) then raise exception 'FAIL combined label marked boxed';end if;
 perform public.move_report_items_to_boxes(array[]::uuid[],array[item,raffle_item]);
 if exists(select 1 from public.logistics_pending where id in(item,raffle_item) and moved_at is null) then raise exception 'FAIL batch boxing';end if;
 -- A paid envelope refunded after binding must not reappear as a live reward after cancelling the label.
 perform public.settle_envelope_payment(ref,'ORD_AUDIT_COMBINED',89.80,'refunded',now());
 begin perform public.assert_shipment_freight(sid);raise exception 'FAIL refunded bound reward';exception when raise_exception then if sqlerrm='FAIL refunded bound reward' then raise;end if;end;
 update public.shipments set status='cancelled' where id=sid;
 if (select cancelled_at from public.logistics_pending where id=item) is null then raise exception 'FAIL refunded reward revived';end if;
 if (select cancelled_at from public.logistics_pending where id=raffle_item) is not null then raise exception 'FAIL unrelated raffle cancelled';end if;
 -- Stale prices never silently change the amount approved in the checkout.
 begin perform public.create_envelope_order_at_price(c,gen_random_uuid(),'estrelas',1,'pack',1);raise exception 'FAIL stale price accepted';exception when raise_exception then if sqlerrm='FAIL stale price accepted' then raise;end if;end;
end $$;
rollback;
