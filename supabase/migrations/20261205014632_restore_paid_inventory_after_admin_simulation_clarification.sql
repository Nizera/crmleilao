-- Remove the temporary complimentary-inventory mechanism; administrators use browser-only simulation.
do $$ begin
 if exists(select 1 from public.envelope_orders where admin_grant_batch is not null) then
  raise exception 'Administrative grant inventory must be removed first';
 end if;
end $$;
do $$
declare signature text; definition text;
begin
 foreach signature in array array['public.envelope_dashboard(date,date)','public.envelope_dashboard_window(timestamptz,timestamptz)'] loop
  definition:=pg_get_functiondef(signature::regprocedure);
  definition:=replace(definition,' and admin_grant_batch is null','');
  execute definition;
 end loop;
end $$;
drop index public.envelope_orders_admin_grant_batch_idx;
alter table public.envelope_orders drop constraint envelope_orders_amount_cents_check;
alter table public.envelope_orders drop constraint envelope_orders_quantity_check;
alter table public.envelope_orders drop column admin_grant_batch;
alter table public.envelope_orders add constraint envelope_orders_amount_cents_check check(amount_cents>0);
alter table public.envelope_orders add constraint envelope_orders_quantity_check check(quantity between 1 and 10);
