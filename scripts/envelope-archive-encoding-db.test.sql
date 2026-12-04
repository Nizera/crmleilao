-- No permanent fixtures, payments or settings changes.
begin;
do $$
declare reference text:='pack_archived_regression_'||gen_random_uuid()::text;
begin
 insert into public.envelope_events(event,detail) values('test_purchase_removed',jsonb_build_object('order',jsonb_build_object('external_reference',reference)));
 perform public.settle_envelope_payment(reference,'ARCHIVED_REGRESSION',34.90,'paid',now());
 if exists(select 1 from public.envelope_orders where external_reference=reference) then raise exception 'FAIL recreated archived order'; end if;
 begin
  perform public.settle_envelope_payment('pack_unknown_'||gen_random_uuid()::text,'UNKNOWN',34.90,'paid',now());
  raise exception 'FAIL accepted unknown reference';
 exception when raise_exception then
  if sqlerrm='FAIL accepted unknown reference' then raise; end if;
 end;
 if exists(select 1 from public.envelope_catalog where players::text like '%'||chr(65533)||'%')
 or exists(select 1 from public.envelope_orders where snapshot->'players' is not null and (snapshot->'players')::text like '%'||chr(65533)||'%')
 or exists(select 1 from public.envelope_units where player like '%'||chr(65533)||'%') then raise exception 'FAIL damaged player names'; end if;
 if has_function_privilege('anon','public.settle_envelope_payment(text,text,numeric,text,timestamptz)','EXECUTE')
 or has_function_privilege('authenticated','public.settle_envelope_payment(text,text,numeric,text,timestamptz)','EXECUTE') then raise exception 'FAIL public payment mutation'; end if;
end $$;
rollback;
