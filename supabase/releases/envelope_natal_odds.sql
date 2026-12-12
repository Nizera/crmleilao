-- New Natal purchases only. Paid order snapshots and revealed cards stay intact.
update public.envelope_catalog
set chances = '[60,30,8,2]'::jsonb
where id = 'natal';
