-- Adiar envio nunca movimenta o item. Lotes e logistics já voltavam com
-- moved_at/moved_by nulos; a loja também deve ficar sem responsável de
-- separação, além de boxed_at nulo e fulfillment_status = 'awaiting'.
do $$
declare
  definition text;
  patched text;
begin
  definition := pg_get_functiondef(
    'public.postpone_report_items(uuid[],uuid[],uuid[],text,text)'::regprocedure
  );
  patched := replace(
    definition,
    'fulfillment_status = ''awaiting'', handled_by = auth.uid()',
    'fulfillment_status = ''awaiting'', handled_by = null'
  );
  if patched = definition
     and position('fulfillment_status = ''awaiting'', handled_by = null' in definition) = 0 then
    raise exception 'Não foi possível ajustar postpone_report_items para manter itens adiados sem movimentação.';
  end if;
  execute patched;
end $$;
