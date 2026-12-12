-- Public Natal launch. Administrative simulation remains separately allowlisted.
update public.envelope_catalog
set chances = '[45,35,15,5]'::jsonb, pilot_only = false, active = true
where id = 'natal';
