begin;
-- Percentual de desconto explícito do lote (ex.: 30 = selo "-30%").
-- arremate_value continua líquido e discount_amount continua em R$:
-- esta coluna só registra o percentual informado, sem mudar nenhum cálculo.
-- Nullable: lotes antigos (sem percentual informado) ficam null e a tela
-- deriva o selo do desconto total até serem editados.
alter table public.lots
  add column if not exists discount_percent numeric(5,2)
  check (discount_percent is null or (discount_percent >= 0 and discount_percent <= 100));
comment on column public.lots.discount_percent is 'Percentual de desconto informado no lote (0-100). Nulo quando o desconto foi só em reais/voucher.';
commit;
notify pgrst, 'reload schema';
