-- Approved price: R$25.00 (2500 cents).
-- Kept inactive until the application assets are deployed.
-- Existing orders and their snapshots are never updated here.
do $natal$
declare price constant integer := 2500;
begin
  alter table public.envelope_catalog drop constraint envelope_catalog_id_check;
  alter table public.envelope_catalog add constraint envelope_catalog_id_check
    check (id in ('lendas','estrelas','desafiante','natal'));
  alter table public.envelope_catalog add column if not exists card_back_image text
    not null default '/envelopes/card-back-v1.webp';
  insert into public.envelope_catalog(id,name,price_cents,image,card_back_image,players,chances,active)
  values('natal','Natal das Legends',price,
    '/envelopes/envelope-natal-named-v2.webp','/envelopes/card-back-natal-v1.webp',
    '["Cristiano Ronaldo","Lionel Messi","Lamine Yamal","Kylian Mbappé","Erling Haaland","Jude Bellingham","Vinícius Júnior","Mohamed Salah","Florian Wirtz","Federico Valverde","Achraf Hakimi","Luis Díaz","Luka Modric","Alphonso Davies","Heung-min Son","Christian Pulisic","Cody Gakpo","Jérémy Doku","Moisés Caicedo","Raúl Jiménez"]'::jsonb,
    '[45,35,15,5]'::jsonb,false)
  on conflict (id) do nothing;
end;
$natal$;

-- Scope access per catalog. Other packs and the global sales switch stay unchanged.
alter table public.envelope_catalog add column if not exists pilot_only boolean not null default false;
update public.envelope_catalog set pilot_only=true where id='natal';

create or replace function public.envelope_catalog_customer_access(p_customer uuid,p_catalog text)
returns boolean language sql stable security definer set search_path='' as $access$
  select coalesce((select not c.pilot_only or exists(
    select 1 from public.envelope_pilot_customers p where p.customer_id=p_customer
  ) from public.envelope_catalog c where c.id=p_catalog),false)
$access$;
revoke all on function public.envelope_catalog_customer_access(uuid,text) from public,anon,authenticated;
grant execute on function public.envelope_catalog_customer_access(uuid,text) to service_role;

-- Public API can ask only about the caller's own account, never another customer.
create or replace function public.envelope_catalog_self_access(p_catalog text)
returns boolean language sql stable security definer set search_path='' as $self$
  select public.envelope_catalog_customer_access(public.current_customer_id(),p_catalog)
$self$;
revoke all on function public.envelope_catalog_self_access(text) from public,anon;
grant execute on function public.envelope_catalog_self_access(text) to authenticated,service_role;

drop policy if exists envelope_catalog_read on public.envelope_catalog;
create policy envelope_catalog_read on public.envelope_catalog for select to authenticated
using (public.is_admin() or not pilot_only or public.envelope_catalog_self_access(id));

create or replace function public.guard_envelope_catalog_access()
returns trigger language plpgsql security definer set search_path='' as $guard$
declare catalog text;
begin
  if tg_table_name='envelope_orders' then
    if new.kind<>'pack' then return new; end if;
    catalog:=new.catalog_id;
  else
    if new.opened_at is not distinct from old.opened_at then return new; end if;
    select catalog_id into catalog from public.envelope_orders where id=new.order_id;
  end if;
  if catalog is not null and not public.envelope_catalog_customer_access(new.customer_id,catalog) then
    raise exception 'Este pacotinho está disponível somente para as contas autorizadas.' using errcode='42501';
  end if;
  return new;
end;
$guard$;
revoke all on function public.guard_envelope_catalog_access() from public,anon,authenticated;
drop trigger if exists envelope_order_catalog_access on public.envelope_orders;
create trigger envelope_order_catalog_access before insert or update of customer_id,catalog_id
on public.envelope_orders for each row execute function public.guard_envelope_catalog_access();
drop trigger if exists envelope_unit_catalog_access on public.envelope_units;
create trigger envelope_unit_catalog_access before update of opened_at
on public.envelope_units for each row execute function public.guard_envelope_catalog_access();

