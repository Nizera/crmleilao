begin;
do $$
declare c uuid:=gen_random_uuid(); other_customer uuid:=gen_random_uuid(); oid uuid; paid_oid uuid;
 unit uuid; paid_unit uuid; ref text; s text; before_rewards integer;
begin
 update public.envelope_settings set enabled=true,pilot_only=false where id=true;
 insert into public.customers(id,name,phone_e164) values(c,'Payment gate fixture','+550000009901'),(other_customer,'Other payment owner','+550000009902');
 oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'desafiante',1,'pack',3490);
 if exists(select 1 from public.envelope_units where order_id=oid) then raise exception 'FAIL unpaid order has units';end if;
 -- Even a privileged fixture-created unit cannot bypass the server payment guard.
 insert into public.envelope_units(order_id,customer_id,sequence) values(oid,c,1) returning id into unit;
 foreach s in array array['creating','pending','failed','cancelled','expired','review','refunded'] loop
  update public.envelope_orders set status=s where id=oid;
  begin
   perform public.open_envelope_unit(c,unit,0,0);
   raise exception 'FAIL opening permitted for %',s;
  exception when raise_exception then if sqlerrm like 'FAIL%' or position('pagamento' in sqlerrm)=0 then raise;end if;end;
  begin
   perform public.open_envelope_batch(c,array[unit],array[0],array[0]);
   raise exception 'FAIL batch opening permitted for %',s;
  exception when raise_exception then if sqlerrm like 'FAIL%' or position('pagamento' in sqlerrm)=0 then raise;end if;end;
 end loop;
 if exists(select 1 from public.logistics_pending where customer_id=c) then raise exception 'FAIL unpaid reward created';end if;
 paid_oid:=public.create_envelope_order_at_price(c,gen_random_uuid(),'desafiante',1,'pack',3490);
 select external_reference into ref from public.envelope_orders where id=paid_oid;
 update public.envelope_orders set mp_order_id='ORD_SECURITY_GATE' where id=paid_oid;
 begin
  perform public.settle_envelope_payment(ref,'ORD_SECURITY_GATE',0.01,'paid',now());
  raise exception 'FAIL incorrect amount accepted';
 exception when raise_exception then if sqlerrm<>'Pagamento divergente.' then raise;end if;end;
 begin
  perform public.settle_envelope_payment(ref,'ORD_DIFFERENT_GATE',34.90,'paid',now());
  raise exception 'FAIL incorrect provider order accepted';
 exception when raise_exception then if sqlerrm<>'Pagamento divergente.' then raise;end if;end;
 if exists(select 1 from public.envelope_units where order_id=paid_oid) then raise exception 'FAIL invalid confirmation created units';end if;
 perform public.settle_envelope_payment(ref,'ORD_SECURITY_GATE',34.90,'paid',now());
 perform public.settle_envelope_payment(ref,'ORD_SECURITY_GATE',34.90,'paid',now());
 if (select count(*) from public.envelope_units where order_id=paid_oid)<>1 then raise exception 'FAIL duplicate paid units';end if;
 select id into paid_unit from public.envelope_units where order_id=paid_oid;
 begin
  perform public.open_envelope_unit(other_customer,paid_unit,0,0);
  raise exception 'FAIL another customer opened package';
 exception when raise_exception then if sqlerrm like 'FAIL%' or position('Pacotinho' in sqlerrm)=0 then raise;end if;end;
 begin
  perform public.open_envelope_batch(c,array[paid_unit,unit],array[0,0],array[0,0]);
  raise exception 'FAIL mixed paid/unpaid batch accepted';
 exception when raise_exception then if sqlerrm like 'FAIL%' or position('pagamento' in sqlerrm)=0 then raise;end if;end;
 if exists(select 1 from public.envelope_units where order_id=paid_oid and opened_at is not null) then raise exception 'FAIL partial batch committed';end if;
 perform public.open_envelope_unit(c,paid_unit,0,0);
 perform public.open_envelope_unit(c,paid_unit,999999,999999);
 select count(*) into before_rewards from public.logistics_pending where customer_id=c;
 if before_rewards<>1 then raise exception 'FAIL duplicated reward';end if;
 perform public.settle_envelope_payment(ref,'ORD_SECURITY_GATE',34.90,'refunded',now());
 begin
  perform public.open_envelope_unit(c,paid_unit,0,0);
  raise exception 'FAIL refunded package opened';
 exception when raise_exception then if sqlerrm like 'FAIL%' or position('pagamento' in sqlerrm)=0 then raise;end if;end;
end $$;
rollback;
