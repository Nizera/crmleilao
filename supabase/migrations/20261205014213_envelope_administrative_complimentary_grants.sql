-- Administrative complimentary grants remain inaccessible to customer writes.
alter table public.envelope_orders add column admin_grant_batch uuid;
alter table public.envelope_orders drop constraint envelope_orders_amount_cents_check;
alter table public.envelope_orders add constraint envelope_orders_amount_cents_check check (
 (admin_grant_batch is null and amount_cents>0)
 or (admin_grant_batch is not null and kind='pack' and amount_cents=0
  and status in ('paid','cancelled') and paid_at is not null
  and fee_percent=0 and fee_cents=0 and refunded_cents=0
  and mp_order_id is null and qr_code is null and qr_code_base64 is null and ticket_url is null
  and external_reference like 'grant_%')
);
alter table public.envelope_orders drop constraint envelope_orders_quantity_check;
alter table public.envelope_orders add constraint envelope_orders_quantity_check
 check(quantity>=1 and quantity<=case when admin_grant_batch is null then 10 else 100 end);
create unique index envelope_orders_admin_grant_batch_idx
 on public.envelope_orders(admin_grant_batch,customer_id,catalog_id) where admin_grant_batch is not null;
comment on column public.envelope_orders.admin_grant_batch is
 'Audited administrative complimentary inventory. No client write access or payment-provider confirmation.';
do $$
declare signature text; definition text;
begin
 foreach signature in array array['public.envelope_dashboard(date,date)','public.envelope_dashboard_window(timestamptz,timestamptz)'] loop
  definition:=pg_get_functiondef(signature::regprocedure);
  definition:=replace(definition,
   'filter(where kind=''pack'' and status=''paid'')',
   'filter(where kind=''pack'' and status=''paid'' and admin_grant_batch is null)');
  execute definition;
 end loop;
end $$;
