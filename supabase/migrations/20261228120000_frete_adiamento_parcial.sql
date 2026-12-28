-- Correcao 28/12/2026 (caso Bruno Amim / Robson Malaquias):
-- ao adiar UM premio de rifa de 29/12 para 05/01, o trigger
-- ensure_raffle_freight_obligation movia a obrigacao de frete INTEIRA
-- de 29/12 para 05/01, mesmo com dezenas de itens/lotes ainda
-- despachaveis em 29/12. Resultado: cliente com frete pago/devido de
-- 29/12 aparecia devendo na emissao, e o Pix novo de frete era gerado
-- para 05/01 (freight_period 29/12 = periodo, envio +7 dias).
--
-- Regra nova, mesma do change_report_items_shipping: a obrigacao so
-- acompanha o adiamento se NADA despachavel restar na data de origem.
-- Restando item, a obrigacao de origem fica onde esta e o destino
-- ganha a sua propria obrigacao (frete e por data de envio).
--
-- Segunda trava: get_due_freight_periods sem lote so enxergava
-- obrigacao 'due' de origem rifa; obrigacao devida de outra origem
-- (leilao/pacotinho/loja) era pulada e o Pix nascia para a data
-- seguinte. Agora vale a obrigacao devida mais antiga de qualquer
-- origem cobravel (external continua fora: reposicao/premio externo
-- e frete da empresa, nunca Pix do cliente).

create or replace function public.ensure_raffle_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_remaining integer;
begin
  if new.source_kind<>'raffle' or new.cancelled_at is not null
     or new.shipping_date is null
     or (new.created_at at time zone 'America/Sao_Paulo')::date<date '2026-12-07'
  then return new; end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    -- Ainda ha o que despachar na origem? A obrigacao de origem nao
    -- se move nem e cancelada: ela pertence ao envio que ficou.
    select
      (select count(*) from public.lots
        where customer_id=new.customer_id and shipping_date=old.shipping_date
          and status in('paid','pending_payment') and shipped_at is null)
      + (select count(*) from public.logistics_pending
          where customer_id=new.customer_id and shipping_date=old.shipping_date
            and cancelled_at is null)
      + (select count(*) from public.store_orders so
          where so.customer_id=new.customer_id and so.shipping_date=old.shipping_date
            and so.payment_status='paid' and so.fulfillment_status<>'fulfilled'
            and exists(select 1 from public.store_order_items i
                        where i.order_id=so.id and i.delivery_kind='physical'))
      into v_remaining;
    if v_remaining=0 then
      -- Nada restou na origem: comportamento anterior. Se ja ha
      -- obrigacao na nova data, a antiga devida de rifa e cancelada;
      -- senao a obrigacao (devida ou paga) acompanha o item adiado.
      if exists(select 1 from public.shipment_freight_obligations
         where customer_id=new.customer_id and shipping_date=new.shipping_date
           and status in('due','reserved','paid','company')) then
        update public.shipment_freight_obligations set status='cancelled',updated_at=now()
         where customer_id=new.customer_id and shipping_date=old.shipping_date
           and origin_modality='raffle' and status='due';
      else
        update public.shipment_freight_obligations
           set shipping_date=new.shipping_date,updated_at=now()
         where customer_id=new.customer_id and shipping_date=old.shipping_date
           and status in('due','paid','company');
      end if;
    end if;
  end if;
  perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'raffle');
  return new;
end $$;
revoke all on function public.ensure_raffle_freight_obligation() from public,anon,authenticated,service_role;

create or replace function public.get_due_freight_periods(p_customer uuid)
returns table(freight_period date, first_lot_id uuid, freight_amount numeric)
language plpgsql security definer set search_path='' as $$
declare rec record; ob public.shipment_freight_obligations%rowtype; q jsonb;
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
      return query select rec.day-7,rec.first_id,20::numeric;
    end if;
  end loop;
  -- Sem lote na data: a obrigacao devida mais antiga de origem
  -- cobravel gera o Pix avulso, sem pular para a data seguinte.
  select o.* into ob from public.shipment_freight_obligations o
   where o.customer_id=p_customer and o.origin_modality<>'external'
     and o.status='due'
     and not exists(select 1 from public.lots l
       where l.customer_id=p_customer and l.status in('pending_payment','paid')
         and l.shipping_date=o.shipping_date
         and (l.arremate_value>0 or l.voucher_amount>0))
   order by o.shipping_date,o.created_at limit 1;
  if found then
    q:=public.freight_unified_quote(p_customer,ob.shipping_date);
    if q->>'status'='due' then
      return query select ob.shipping_date-7,null::uuid,20::numeric;
    end if;
  end if;
  return;
end $$;
revoke all on function public.get_due_freight_periods(uuid) from public,anon,authenticated;
grant execute on function public.get_due_freight_periods(uuid) to service_role;
