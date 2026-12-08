-- Correção urgente (Adécio Winter, 07/12/2026): movimentar prêmio de rifa
-- pelo relatório retornava erro genérico. A pré-validação de
-- move_report_items_to_boxes lê raffle_awards, tabela sem SELECT para
-- authenticated (RLS sem policy), e a função era security invoker:
-- 42501 permission denied. A função já exige has_staff_write() no início,
-- como box_raffle_award/handle_*; rodar como definer resolve sem expor
-- raffle_awards. Confirmação na tela, adiar sem movimentar e isolamento
-- de item sem pagamento ficam inalterados.
begin;

alter function public.move_report_items_to_boxes(uuid[],uuid[]) security definer;
alter function public.move_report_items_to_boxes(uuid[],uuid[]) set search_path='';

revoke all on function public.move_report_items_to_boxes(uuid[],uuid[]) from public,anon;
grant execute on function public.move_report_items_to_boxes(uuid[],uuid[]) to authenticated;

commit;
