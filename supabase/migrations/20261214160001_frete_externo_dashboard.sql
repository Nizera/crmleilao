-- Frete pago por fora conta no dashboard igual ao frete do leilao
-- (Daniel, 14/12/2026): o recibo externo nascia com paid_at nulo e o
-- dashboard (que soma frete pela data do pagamento) nao contabilizava.
-- Credito reaproveitado (ex.: Simei, pago em cobranca anterior) NAO ganha
-- recibo novo nem data nova: continua contando uma vez, na data original.
begin;

create or replace function public.record_external_freight_payment(p_customer uuid,p_day date,p_reason text) returns uuid
language plpgsql security definer set search_path to '' as $$
declare receipt uuid;
begin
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
     and status in('due','reserved','paid');
  return receipt;
end $$;

revoke all on function public.record_external_freight_payment(uuid,date,text) from public,anon;
grant execute on function public.record_external_freight_payment(uuid,date,text) to authenticated;

-- Backfill: recibos externos ja liberados sem data de pagamento passam a
-- contar no dashboard na data em que foram registrados.
update public.charges ch
   set paid_at=coalesce(
         (select min(o.paid_at) from public.shipment_freight_obligations o
           where o.charge_id=ch.id and o.paid_at is not null),
         ch.created_at),
       updated_at=now()
 where ch.status='approved' and ch.freight_amount>0 and ch.paid_at is null
   and ch.external_reference like 'manual_freight\_%';

commit;
