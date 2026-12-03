begin;
create function public.envelope_shipping_queue_states(p_customers uuid[],p_day date) returns table(customer_id uuid,quote jsonb)
language sql stable security definer set search_path='' as $$
 select cid,public.envelope_freight_quote(cid,p_day) from unnest(p_customers) cid;
$$;
revoke all on function public.envelope_shipping_queue_states(uuid[],date) from public,anon,authenticated;
grant execute on function public.envelope_shipping_queue_states(uuid[],date) to service_role;
commit;
