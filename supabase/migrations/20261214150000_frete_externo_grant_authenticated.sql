-- Botão "Liberar frete · pago por fora": a tela chama a função como
-- usuário logado (authenticated). A migration 20261208120000 recriou a
-- função com grant só para service_role, quebrando o botão (42501).
-- A proteção continua interna: record_external_freight_payment_before_unified
-- exige has_staff_write().
grant execute on function public.record_external_freight_payment(uuid, date, text) to authenticated;
