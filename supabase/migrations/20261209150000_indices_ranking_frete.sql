-- Índices de cobertura para as consultas que deram timeout no log de
-- 07–09/12/2026 (ranking público da rifa e resumo de frete do painel).
-- Somente índices: nenhuma regra de negócio muda.

-- Ranking de compradores: agregação por campanha/cliente só de pedidos
-- pagos, lendo numbers e paid_at. Índice parcial cobrindo permite
-- index-only scan mesmo com a campanha grande.
create index if not exists raffle_orders_ranking_idx
  on public.raffle_orders (campaign_id, customer_id)
  include (numbers, paid_at)
  where status = 'paid';

-- Frete disponível/reservado do cliente: cobranças com frete por
-- cliente e status, sem tocar na tabela para os campos lidos.
create index if not exists charges_customer_freight_idx
  on public.charges (customer_id, status)
  include (freight_amount, freight_period, paid_at, created_at)
  where freight_amount > 0;

-- Data de envio do frete de uma cobrança: menor shipping_date dos
-- lotes da cobrança.
create index if not exists lots_charge_shipping_idx
  on public.lots (charge_id, shipping_date)
  where charge_id is not null;

-- Frete de pacotinhos do cliente (pago/reservado) por cliente.
create index if not exists envelope_orders_customer_freight_idx
  on public.envelope_orders (customer_id, status)
  include (kind, freight_cents, shipping_date, shipment_id, created_at)
  where kind = 'freight' or freight_cents > 0;
