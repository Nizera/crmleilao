-- Indices para as telas administrativas mais pesadas (dashboard, relatorios,
-- rifas e pacotinhos). Somente indices: nenhuma mudanca de dados ou regras.
-- Dashboard: lotes nao expirados por data de cadastro.
create index if not exists lots_active_created_idx
  on public.lots (created_at, id)
  where payment_expired_at is null;
-- Rifas: leitura global de pedidos recentes da apresentacao.
create index if not exists raffle_orders_created_idx
  on public.raffle_orders (created_at desc, id);
-- Pacotinhos: figurinhas abertas por periodo.
create index if not exists envelope_units_opened_idx
  on public.envelope_units (opened_at desc, id)
  where opened_at is not null;
-- Relatorios/envios: pedidos pagos da loja por cadastro.
create index if not exists store_orders_paid_created_idx
  on public.store_orders (created_at, id)
  where payment_status = 'paid';
