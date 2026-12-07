-- Indicadores de rifas agregados no banco.
--
-- Antes, /admin/rifa e /painel/rifas liam até 5.000 pedidos (incluindo o
-- array `numbers`) a cada abertura só para somar cotas e valores em memória.
-- Esta função devolve uma linha por campanha; o app mantém fallback com
-- cache curto enquanto a migration não é aplicada.
begin;

create or replace function public.raffle_campaign_summaries(p_campaigns uuid[] default null)
returns table (
  campaign_id uuid,
  paid bigint,
  reserved bigint,
  received numeric,
  instant_prizes bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with scoped as (
    select c.id
    from public.raffle_campaigns c
    where p_campaigns is null or c.id = any (p_campaigns)
  ),
  orders_agg as (
    select
      o.campaign_id,
      coalesce(sum(cardinality(o.numbers)) filter (where o.status = 'paid'), 0)::bigint as paid,
      coalesce(sum(cardinality(o.numbers)) filter (where o.status in ('creating', 'pending', 'review')), 0)::bigint as reserved,
      coalesce(sum(o.amount) filter (where o.status = 'paid'), 0) as received
    from public.raffle_orders o
    join scoped s on s.id = o.campaign_id
    group by o.campaign_id
  ),
  prizes_agg as (
    select p.campaign_id, count(*)::bigint as instant_prizes
    from public.raffle_prizes p
    join scoped s on s.id = p.campaign_id
    where p.kind = 'instant'
    group by p.campaign_id
  )
  select
    s.id,
    coalesce(o.paid, 0),
    coalesce(o.reserved, 0),
    coalesce(o.received, 0),
    coalesce(p.instant_prizes, 0)
  from scoped s
  left join orders_agg o on o.campaign_id = s.id
  left join prizes_agg p on p.campaign_id = s.id;
$$;

revoke all on function public.raffle_campaign_summaries(uuid[]) from public, anon, authenticated;
grant execute on function public.raffle_campaign_summaries(uuid[]) to service_role;

commit;
