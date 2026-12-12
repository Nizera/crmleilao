-- New Natal purchases only. Paid order snapshots and revealed cards stay intact.
update public.envelope_catalog
set chances = '[45,35,15,5]'::jsonb
where id = 'natal';
