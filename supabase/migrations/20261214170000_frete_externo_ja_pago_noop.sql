-- Liberar manualmente um frete que ja esta pago (ex.: Julio Sergio,
-- envio 15/12 pago em 08/12 na cobranca CE8BABA34) nao pode gerar recibo
-- novo nem duplicar o valor no dashboard. Se a obrigacao da data ja esta
-- paid com recibo, a liberacao e um no-op que devolve o recibo original.
begin;

create or replace function public.record_external_freight_payment(p_customer uuid,p_day date,p_reason text) returns uuid
language plpgsql security definer set search_path to '' as $$
declare receipt uuid; existing uuid;
begin
  if not public.has_staff_write() then raise exception 'Acesso negado.' using errcode='42501';end if;
  select charge_id into existing
    from public.shipment_freight_obligations
   where customer_id=p_customer and shipping_date=p_day
     and status='paid' and charge_id is not null;
  if found then return existing;end if;
  receipt:=public.record_external_freight_payment_before_unified(p_customer,p_day,p_reason);
  -- Somente recibo externo (manual_freight_*): carimba a data do
  -- recebimento para o dashboard contabilizar. Recibo reaproveitado de
  -- cobranca ja paga mantem o paid_at original (sem duplicar).
  update public.charges
     set paid_at=coalesce(paid_at,now()),updated_at=now()
   where id=receipt and external_reference like 'manual_freight\_%';
  perform public.freight_obligation_ensure(p_customer,p_day,'external');
  update public.shipment_freight_obligations
     set status='paid',paid_modality='external',charge_id=receipt,
         reason=p_reason,paid_at=coalesce(paid_at,now()),updated_at=now()
   where customer_id=p_customer and shipping_date=p_day
     and status in('due','reserved');
  return receipt;
end $$;

revoke all on function public.record_external_freight_payment(uuid,date,text) from public,anon;
grant execute on function public.record_external_freight_payment(uuid,date,text) to authenticated;

commit;
