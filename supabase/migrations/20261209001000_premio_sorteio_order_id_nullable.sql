-- Prêmio de sorteio da live não tem pedido de pacotinho: a unidade da
-- coleção fica com order_id null (logística replacement, frete empresa).
alter table public.envelope_units alter column order_id drop not null;
