create or replace function public.envelope_dashboard_window(p_from timestamptz,p_to timestamptz) returns jsonb
language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'gross_cents',coalesce(sum(amount_cents) filter(where kind='pack' and paid_at is not null),0),
 'fees_cents',coalesce(sum(fee_cents) filter(where kind='pack' and paid_at is not null),0),
 'refunds_cents',coalesce(sum(refunded_cents) filter(where kind='pack' and paid_at is not null),0),
 'freight_cents',coalesce(sum(amount_cents-fee_cents-refunded_cents) filter(where kind='freight' and paid_at is not null),0),
 'sold',coalesce(sum(quantity) filter(where kind='pack' and status='paid'),0),
 'orders',count(*) filter(where kind='pack' and status='paid'),
 'review_cents',coalesce(sum(amount_cents) filter(where status='review'),0),
 'opened',(select count(*) from public.envelope_units where opened_at>=p_from and opened_at<p_to),
 'unopened',(select count(*) from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where o.status='paid' and u.opened_at is null),
 'distribution',(select coalesce(jsonb_agg(x),'[]') from(select rarity,count(*) quantity from public.envelope_units where opened_at>=p_from and opened_at<p_to group by rarity)x)
) from public.envelope_orders where coalesce(paid_at,created_at)>=p_from and coalesce(paid_at,created_at)<p_to;
$$;
revoke all on function public.envelope_dashboard_window(timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.envelope_dashboard_window(timestamptz,timestamptz) to service_role;
