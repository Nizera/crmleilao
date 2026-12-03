begin;
create function public.create_envelope_order_at_price(p_customer uuid,p_request uuid,p_catalog text,p_quantity integer,p_kind text,p_expected_cents integer) returns uuid
language plpgsql security definer set search_path='' as $$
declare oid uuid; price integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 select id into oid from public.envelope_orders where customer_id=p_customer and request_key=p_request;
 if found then return oid; end if;
 if p_kind='pack' then
  select price_cents into price from public.envelope_catalog where id=p_catalog and active for share;
  if not found or p_expected_cents is distinct from price then raise exception 'O preço do pacotinho mudou. Feche os detalhes e confira o preço atualizado antes de comprar.'; end if;
 end if;
 return public.create_envelope_order(p_customer,p_request,p_catalog,p_quantity,p_kind);
end; $$;
revoke all on function public.create_envelope_order_at_price(uuid,uuid,text,integer,text,integer) from public,anon,authenticated;
grant execute on function public.create_envelope_order_at_price(uuid,uuid,text,integer,text,integer) to service_role;
commit;
