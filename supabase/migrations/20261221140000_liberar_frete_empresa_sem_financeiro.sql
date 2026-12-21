-- Liberar envio com frete pago pela empresa (Daniel, 21/12/2026, caso
-- Daniel Andreati): a obrigacao vira status 'company', sem cobranca,
-- sem paid_at e sem gerar os R$ 20 no financeiro/dashboard. Diferente de
-- record_external_freight_payment ("cliente pagou por fora"), que cria o
-- recibo de R$ 20 porque o dinheiro entrou de verdade.
begin;

create or replace function public.release_company_freight(
  p_customer uuid, p_day date, p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare o public.shipment_freight_obligations%rowtype; oid uuid;
begin
  if not public.has_staff_write() then
    raise exception 'Acesso negado.' using errcode='42501';
  end if;
  if p_customer is null or p_day is null or p_reason is null
     or char_length(btrim(p_reason)) not between 5 and 350 then
    raise exception 'Informe a data do envio e o motivo da liberação.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_customer::text,0));
  if not exists(select 1 from public.customers where id=p_customer) then
    raise exception 'Cliente não encontrado.';
  end if;

  select * into o from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved','paid','company')
   for update;
  if found and o.status='company' then return o.id; end if;
  if found and o.status='paid' then
    raise exception 'O frete deste envio já está pago. Nada foi alterado.';
  end if;

  -- Crédito já pago disponível para esta data libera a emissão sem a
  -- empresa assumir: marcar 'company' aqui deixaria o crédito reutilizável
  -- no próximo envio (o vazamento corrigido em 21/12).
  if exists(select 1 from public.available_shipment_freight(p_customer,p_day))
     or exists(select 1 from public.available_store_freight(p_customer,p_day))
     or exists(select 1 from public.available_envelope_freight(p_customer,p_day))
  then
    raise exception 'Este envio já tem frete pago/crédito disponível. Nada foi alterado.';
  end if;

  -- Pix em aberto com frete embutido: se o cliente pagar depois, os R$ 20
  -- entram mesmo com a liberação da empresa. Exige conferir/cancelar antes.
  if exists(select 1 from public.charges c
     where c.customer_id=p_customer and c.freight_amount>0
       and c.status in('pending','in_process')
       and public.charge_freight_shipping_date(c.id)=p_day)
     or exists(select 1 from public.store_orders s
     where s.customer_id=p_customer and s.freight_amount>0
       and s.shipping_date=p_day
       and s.payment_status in('creating','pending','partially_refunded','payment_review'))
     or exists(select 1 from public.envelope_orders e
     where e.customer_id=p_customer
       and (e.kind='freight' or e.freight_cents>0)
       and e.shipping_date=p_day
       and e.status in('creating','pending','review'))
  then
    raise exception 'Há um Pix de frete em aberto para este envio. Confira ou cancele antes de liberar pela empresa.';
  end if;

  oid:=public.freight_obligation_ensure(p_customer,p_day,'external');
  update public.shipment_freight_obligations
     set status='company',
         reserved_modality=null,
         paid_modality=null,
         charge_id=null,
         store_order_id=null,
         envelope_order_id=null,
         paid_at=null,
         reason=btrim(p_reason),
         updated_at=now()
   where id=oid and status in('due','reserved');
  return oid;
end $$;
revoke all on function public.release_company_freight(uuid,date,text)
  from public,anon;
grant execute on function public.release_company_freight(uuid,date,text)
  to authenticated;

-- Fila de envios distingue empresa de pago (antes os dois viravam 'paid').
create or replace function public.shipping_freight_states(p_customers uuid[],p_day date)
returns table(customer_id uuid,status text)
language sql stable security definer set search_path='' as $$
  select base.customer_id,
    case
      when o.status='company' then 'company'
      when o.status='paid' then 'paid'
      when o.status='reserved' then 'awaiting'
      when o.status='due' then 'due'
      else base.status end
  from public.shipping_freight_states_before_unified(p_customers,p_day) base
  left join public.shipment_freight_obligations o
    on o.customer_id=base.customer_id and o.shipping_date=p_day
   and o.status in('due','reserved','paid','company');
$$;
revoke all on function public.shipping_freight_states(uuid[],date)
  from public,anon,authenticated;
grant execute on function public.shipping_freight_states(uuid[],date)
  to service_role;

commit;
