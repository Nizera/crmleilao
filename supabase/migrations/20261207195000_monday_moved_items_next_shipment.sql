-- Complemento do reparo de 07/12/2026: item adquirido na segunda não entra
-- no envio de terça mesmo que já tenha sido movido/separado (moved_at).
-- A tela de 08/12 deve conter somente itens adquiridos até domingo.
-- Preserva apenas item já vinculado a envio, cancelado e rifa com data
-- explícita da campanha.
begin;

update public.logistics_pending p
set shipping_date=date '2026-12-15'
where p.source_kind in ('raffle','envelope')
  and (p.created_at at time zone 'America/Sao_Paulo')::date=date '2026-12-07'
  and p.shipping_date=date '2026-12-08'
  and p.cancelled_at is null
  and p.shipment_id is null
  and (p.source_kind='envelope' or not exists(
    select 1 from public.raffle_awards a
    join public.raffle_campaigns c on c.id=a.campaign_id
    where a.logistics_id=p.id and c.shipping_date is not null));

update public.lots l
set shipping_date=date '2026-12-15'
where l.auction_date=date '2026-12-07'
  and l.shipping_date=date '2026-12-08'
  and not exists(
    select 1 from public.shipment_lots sl
    join public.shipments s on s.id=sl.shipment_id
    where sl.lot_id=l.id and s.status<>'cancelled');

commit;
