-- Preserve removed test payments in the audit log without resurrecting deleted purchases.
do $migration$
declare definition text; patched text;
begin
 definition:=pg_get_functiondef('public.settle_envelope_payment(text,text,numeric,text,timestamptz)'::regprocedure);
 if position('test_purchase_removed' in definition)=0 then
  patched:=regexp_replace(definition,
   'if not found then raise exception ''[^'']*''; end if;',
   $replacement$if not found then
    if exists(select 1 from public.envelope_events where event='test_purchase_removed'
      and detail->'order'->>'external_reference'=p_reference) then return; end if;
    raise exception '%', U&'Pedido n\00E3o encontrado.';
   end if;$replacement$);
  if patched=definition then raise exception 'Payment archive guard could not be installed'; end if;
  execute patched;
 end if;
end $migration$;
