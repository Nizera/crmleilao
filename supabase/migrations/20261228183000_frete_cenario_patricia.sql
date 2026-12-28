-- Cenario Patricia Sant Ana (28/12/2026), nao coberto pelo estresse:
-- premio de rifa com envio 29/12, mas a obrigacao de frete estava
-- datada de 05/01 (arrastada pelo adiamento parcial anterior as
-- PRs #97/#98, que movia a obrigacao inteira). O Pix avulso mirava
-- a obrigacao devida mais antiga (05/01) e ignorava a mercadoria
-- despachavel de 29/12 sem obrigacao viva: o pagamento baixou em
-- 05/01, a emissao de 29/12 saiu como empresa, foi cancelada e o
-- cancelamento criou um devido novo de 29/12 (frete "pendente"
-- mesmo ja pago).
--
-- Correcao: o devido cobravel sem lote passa a ser a data
-- despachavel mais antiga (rifa/pacotinho/loja) cuja cotacao esteja
-- 'due', mesmo sem obrigacao viva na data. Obrigacao futura
-- arrastada nao desvia mais o Pix da mercadoria que sai primeiro.
-- A reserva cria a obrigacao da data certa e a baixa cai nela.

create or replace function public.get_due_freight_shipping_dates(p_customer uuid)
returns table(shipping_date date,first_lot_id uuid,freight_amount numeric)
language plpgsql security definer set search_path='' as $$
declare rec record; q jsonb; v_day date;
begin
  for rec in
    select l.shipping_date as day,
           (array_agg(l.id order by l.created_at,l.id))[1] as first_id
      from public.lots l
     where l.customer_id=p_customer and l.status in('pending_payment','paid')
       and l.shipping_date is not null
       and (l.arremate_value>0 or l.voucher_amount>0)
       and not exists(select 1 from public.lot_freight_waivers w
         where w.lot_id=l.id and w.customer_id=l.customer_id)
       and not exists(select 1 from public.shipment_lots sl
         join public.shipments s on s.id=sl.shipment_id
         where sl.lot_id=l.id and s.status<>'cancelled')
     group by l.shipping_date
     order by l.shipping_date
  loop
    q:=public.freight_unified_quote(p_customer,rec.day);
    if q->>'status'='due' then
      return query select rec.day,rec.first_id,20::numeric;
    end if;
  end loop;
  -- Sem lote: data despachavel mais antiga (rifa/pacotinho/loja ou
  -- obrigacao devida com mercadoria) cuja cotacao esteja 'due'.
  -- Item de reposicao nao cobra; obrigacao orfa sem mercadoria nao
  -- gera Pix (freight_dispatchable_count>0 nas duas fontes).
  for v_day in
    select distinct x.day from (
      select p.shipping_date as day from public.logistics_pending p
       where p.customer_id=p_customer and p.cancelled_at is null
         and p.source_kind in('raffle','envelope')
         and p.shipping_date is not null
      union
      select so.shipping_date from public.store_orders so
       where so.customer_id=p_customer and so.payment_status='paid'
         and so.fulfillment_status<>'fulfilled'
         and so.shipping_date is not null
         and exists(select 1 from public.store_order_items i
                     where i.order_id=so.id and i.delivery_kind='physical')
      union
      select o.shipping_date from public.shipment_freight_obligations o
       where o.customer_id=p_customer and o.origin_modality<>'external'
         and o.status='due'
    ) x
    where public.freight_dispatchable_count(p_customer,x.day)>0
      and not exists(select 1 from public.lots l
        where l.customer_id=p_customer and l.status in('pending_payment','paid')
          and l.shipping_date=x.day
          and (l.arremate_value>0 or l.voucher_amount>0))
    order by x.day
  loop
    q:=public.freight_unified_quote(p_customer,v_day);
    if q->>'status'='due' then
      return query select v_day,null::uuid,20::numeric;
      return;
    end if;
  end loop;
  return;
end $$;
revoke all on function public.get_due_freight_shipping_dates(uuid)
  from public,anon,authenticated;
grant execute on function public.get_due_freight_shipping_dates(uuid)
  to service_role;
