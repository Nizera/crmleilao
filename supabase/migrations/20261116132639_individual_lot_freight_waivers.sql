create table public.lot_freight_waivers (
 lot_id uuid primary key references public.lots(id),
 customer_id uuid not null references public.customers(id),
 reason text not null check(length(trim(reason))>=10),
 created_at timestamptz not null default now()
);
create index lot_freight_waivers_customer on public.lot_freight_waivers(customer_id);
alter table public.lot_freight_waivers enable row level security;
revoke all on public.lot_freight_waivers from public,anon,authenticated;
grant select,insert,update,delete on public.lot_freight_waivers to service_role;
comment on table public.lot_freight_waivers is 'Administrative freight exceptions for individual lots only. Does not record payment, credit, or exemption of future purchases.';
create or replace function public.get_due_freight_periods_before_checkout(p_customer uuid)
returns table(freight_period date,first_lot_id uuid,freight_amount numeric)
language sql stable security definer set search_path='' as $$
 select l.auction_date-((extract(dow from l.auction_date)::integer-2+7)%7),l.id,20::numeric
 from public.lots l where l.customer_id=p_customer and l.status in('pending_payment','paid')
 and not exists(select 1 from public.lot_freight_waivers w where w.lot_id=l.id and w.customer_id=l.customer_id)
 and not (l.arremate_value=0 and exists(select 1 from public.external_prize_freight_releases r where r.lot_id=l.id and r.customer_id=p_customer))
 and not exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id where sl.lot_id=l.id and s.status<>'cancelled')
 and not exists(select 1 from public.available_shipment_freight(p_customer))
 and not exists(select 1 from public.charges c where c.customer_id=p_customer and c.freight_amount>0 and c.status in('pending','in_process'))
 order by l.created_at,l.id limit 1;
$$;
