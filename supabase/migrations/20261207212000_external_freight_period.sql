-- Frete pago por fora: p_day é a data do envio, não o início do período.
--
-- O período de frete abre na terça e o envio sai na terça seguinte.
-- charge_freight_shipping_date() traduz um crédito sem lote vinculado como
-- freight_period + 7; portanto, para liberar o envio de p_day, o recibo
-- externo precisa gravar freight_period = p_day - 7. A fórmula anterior
-- gravava a terça do próprio envio e, após a separação por data, esse
-- crédito passou a ser interpretado como destinado ao envio seguinte.
begin;

create or replace function public.freight_period_for_shipping_date(p_day date)
returns date language sql immutable set search_path='' as $$
  select p_day - 7;
$$;
revoke all on function public.freight_period_for_shipping_date(date)
  from public,anon,authenticated;
grant execute on function public.freight_period_for_shipping_date(date)
  to service_role;

-- Pix pendente bloqueia somente o envio ao qual o crédito se destina.
create or replace function public.assert_customer_shipping_ready_for_date(p_customer uuid,p_day date) returns void
language plpgsql security definer set search_path='' as $$
begin
 if p_customer is null or p_day is null then raise exception 'Informe cliente e data do envio.';end if;
 if exists(select 1 from public.lots where customer_id=p_customer and status='pending_payment' and coalesce(shipping_date,p_day)=p_day) then raise exception 'Não é possível emitir: há lotes pendentes de pagamento para esta data de envio.';end if;
 if exists(select 1 from public.charges c where c.customer_id=p_customer and c.status in('pending','in_process') and ((c.freight_amount>0 and public.charge_freight_shipping_date(c.id)=p_day) or exists(select 1 from public.lots l where l.charge_id=c.id and coalesce(l.shipping_date,p_day)=p_day))) then raise exception 'Não é possível emitir: há um Pix pendente referente a esta data de envio.';end if;
 if exists(select 1 from public.lots where customer_id=p_customer and status in('paid','pending_payment') and coalesce(shipping_date,p_day)=p_day)
 and exists(select 1 from public.get_due_freight_periods(p_customer)) then raise exception 'Não é possível emitir: há frete pendente para este envio.';end if;
end $$;
revoke all on function public.assert_customer_shipping_ready_for_date(uuid,date) from public,anon,authenticated;
grant execute on function public.assert_customer_shipping_ready_for_date(uuid,date) to service_role;

create or replace function public.record_external_freight_payment(p_customer uuid,p_day date,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare receipt uuid; ref text; period date;
begin
 if not public.has_staff_write() then raise exception 'Acesso negado.' using errcode='42501';end if;
 if p_day is null or p_reason is null or char_length(trim(p_reason)) not between 5 and 350 then raise exception 'Informe a data e o motivo da confirmação.';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 if not exists(select 1 from public.customers where id=p_customer) then raise exception 'Cliente não encontrado.';end if;
 ref:='manual_freight_'||p_customer::text||'_'||p_day::text;
 period:=public.freight_period_for_shipping_date(p_day);

 select id into receipt
 from public.charges
 where external_reference=ref and customer_id=p_customer and status='approved';
 if found then
  -- Retry de recibo criado pela fórmula antiga: corrige somente se ainda
  -- não foi consumido, preservando código, valor, status e descrição.
  if not exists(select 1 from public.shipment_freight_usage u
    join public.shipments s on s.id=u.shipment_id
    where u.charge_id=receipt and s.status<>'cancelled') then
   update public.charge_freight_items
   set freight_period=period
   where charge_id=receipt and customer_id=p_customer
     and freight_period=p_day-((extract(dow from p_day)::int-2+7)%7);
   update public.charges
   set freight_period=period
   where id=receipt and customer_id=p_customer and status='approved'
     and amount=20 and freight_amount=20
     and freight_period=p_day-((extract(dow from p_day)::int-2+7)%7);
  end if;
  return receipt;
 end if;

 -- Crédito já disponível para ESTA data dispensa novo recibo; crédito
 -- futuro não satisfaz o envio atual e crédito atual não é consumido
 -- antecipadamente por uma liberação do envio futuro com necessidade aberta.
 select charge_id into receipt
 from public.available_shipment_freight(p_customer,p_day)
 limit 1;
 if found then return receipt;end if;

 if exists(select 1 from public.charges c
   where c.customer_id=p_customer and c.freight_amount>0
     and c.status in('pending','in_process')
     and public.charge_freight_shipping_date(c.id)=p_day)
 then raise exception 'Há um Pix de frete em aberto para este envio. Confira ou cancele antes de registrar recebimento por fora.';end if;

 insert into public.charges(customer_id,amount,freight_amount,freight_period,status,external_reference,description,created_by,paid_at)
 values(p_customer,20,20,period,'approved',ref,'Frete pago por fora: '||trim(p_reason),auth.uid(),null)
 returning id into receipt;
 return receipt;
end $$;
revoke all on function public.record_external_freight_payment(uuid,date,text) from public,anon;
grant execute on function public.record_external_freight_payment(uuid,date,text) to authenticated;

-- Reparo guardado dos recibos externos ainda não consumidos cuja referência
-- comprova a data de envio pretendida e cujo lote aberto confirma essa data.
-- Recibos já consumidos e vizinhos ficam intactos. Idempotente: após o
-- reparo, freight_period deixa de igualar a fórmula antiga.
with candidates as (
  select c.id,c.customer_id,
    substring(c.external_reference from '([0-9]{4}-[0-9]{2}-[0-9]{2})$')::date as shipping_day
  from public.charges c
  where c.external_reference ~ '^manual_freight_[0-9a-f-]{36}_[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and substring(c.external_reference from 16 for 36)=c.customer_id::text
    and c.status='approved' and c.amount=20 and c.freight_amount=20
    and c.paid_at is null
    and c.description like 'Frete% pago por fora%'
    and c.freight_period=
      substring(c.external_reference from '([0-9]{4}-[0-9]{2}-[0-9]{2})$')::date
      - ((extract(dow from substring(c.external_reference from '([0-9]{4}-[0-9]{2}-[0-9]{2})$')::date)::int-2+7)%7)
    and not exists(select 1 from public.shipment_freight_usage u
      join public.shipments s on s.id=u.shipment_id
      where u.charge_id=c.id and s.status<>'cancelled')
    and exists(select 1 from public.lots l
      where l.customer_id=c.customer_id
        and l.status in('paid','pending_payment')
        and l.shipping_date=
          substring(c.external_reference from '([0-9]{4}-[0-9]{2}-[0-9]{2})$')::date)
), updated_items as (
  update public.charge_freight_items f
  set freight_period=public.freight_period_for_shipping_date(c.shipping_day)
  from candidates c
  where f.charge_id=c.id and f.customer_id=c.customer_id
    and f.freight_period=c.shipping_day-((extract(dow from c.shipping_day)::int-2+7)%7)
  returning f.charge_id
)
update public.charges c
set freight_period=public.freight_period_for_shipping_date(candidates.shipping_day)
from candidates
where c.id=candidates.id;

commit;
