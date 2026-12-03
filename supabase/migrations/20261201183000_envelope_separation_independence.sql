begin;
-- Payment/ownership checks remain strict; physical boxing remains independent of label creation.
create or replace function public.assert_envelope_shipping_ready(p_customer uuid,p_day date,p_shipment uuid default null) returns void
language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.logistics_pending p left join public.envelope_units u on u.logistics_id=p.id left join public.envelope_orders o on o.id=u.order_id
 where p.customer_id=p_customer and p.shipping_date<=p_day and p.source_kind='envelope' and (p.shipment_id=p_shipment or (p.shipment_id is null and p.cancelled_at is null))
 and (o.status is distinct from 'paid' or p.cancelled_at is not null or p.shipping_declared_value<=0)) then
 raise exception 'Confira o pagamento das figurinhas dos pacotinhos antes de emitir.'; end if;
end; $$;

create or replace function public.handle_envelope_logistics(p_id uuid,p_action text,p_day date default null) returns void
language plpgsql security definer set search_path='' as $$
declare p public.logistics_pending%rowtype;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 select * into p from public.logistics_pending where id=p_id and source_kind='envelope' for update;
 if not found or p.cancelled_at is not null then raise exception 'Figurinha indisponível.'; end if;
 if not exists(select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where u.logistics_id=p.id and o.status='paid') then raise exception 'Confira o pagamento desta figurinha antes de separar.'; end if;
 if p.shipment_id is not null and p_action<>'box' then raise exception 'Cancele a etiqueta antes de alterar o item.'; end if;
 if p_action='box' then update public.logistics_pending set moved_at=coalesce(moved_at,now()),moved_by=coalesce(moved_by,auth.uid()) where id=p.id;
 elsif p_action='reopen' then update public.logistics_pending set moved_at=null,moved_by=null where id=p.id;
 elsif p_action='reschedule' and p_day is not null and extract(dow from p_day)=2 then update public.logistics_pending set shipping_date=p_day where id=p.id;
 else raise exception 'Ação inválida.'; end if;
end; $$;

create or replace function public.release_logistics_on_cancel() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status='cancelled' and old.status is distinct from new.status then
  update public.logistics_pending l set shipment_id=null,
   cancelled_at=case when l.source_kind='raffle' and not exists(
    select 1 from public.raffle_awards a join public.raffle_orders o on o.id=a.order_id where a.logistics_id=l.id and o.status='paid') then coalesce(l.cancelled_at,now())
   when l.source_kind='envelope' and not exists(
    select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where u.logistics_id=l.id and o.status='paid') then coalesce(l.cancelled_at,now())
   else l.cancelled_at end where l.shipment_id=new.id;
 end if;
 return new;
end; $$;
commit;
