import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const read=file=>readFile(new URL(file,import.meta.url),'utf8');

// Prioridade 1 (Daniel, 28/12/2026): data de envio e a chave unica.
// Casos reais do dia: Joao Felippe (lote novo mesma data, frete pago,
// nao cobra), Bruno Amim (Pix gravado para 29/12 baixa em 29/12 mesmo
// com item adiado), Robson (adiamento parcial nao rouba obrigacao).
test('Frete: data de envio manda na cobranca, baixa e adiamento',async()=>{
 const db=new PGlite();
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const cust=n=>`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12,'0')}`;
 try{
  await db.exec(`
   create role service_role; create role anon; create role authenticated;
   create table public.customers(id uuid primary key);
   create table public.charges(id uuid primary key default gen_random_uuid(),customer_id uuid,status text default 'pending',freight_amount numeric default 0,freight_period date,amount numeric default 0,paid_at timestamptz,created_at timestamptz default now());
   create table public.lots(id uuid primary key default gen_random_uuid(),customer_id uuid,charge_id uuid,status text,shipping_date date,shipped_at timestamptz,arremate_value numeric default 30,voucher_amount numeric default 0,created_at timestamptz default now());
   create table public.logistics_pending(id uuid primary key default gen_random_uuid(),customer_id uuid,source_kind text,shipping_date date,cancelled_at timestamptz,created_at timestamptz default now());
   create table public.store_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,payment_status text,fulfillment_status text,freight_amount numeric default 0,paid_at timestamptz);
   create table public.store_order_items(id uuid primary key default gen_random_uuid(),order_id uuid,delivery_kind text);
   create table public.envelope_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text,kind text,freight_cents integer default 0,paid_at timestamptz);
   create table public.shipments(id uuid primary key default gen_random_uuid(),status text);
   create table public.shipment_lots(shipment_id uuid,lot_id uuid);
   create table public.lot_freight_waivers(lot_id uuid,customer_id uuid);
   create table public.charge_freight_items(charge_id uuid,customer_id uuid,freight_period date not null,freight_amount numeric not null,first_lot_id uuid,status text not null,primary key(charge_id,freight_period));
   create table public.shipment_freight_obligations(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text,origin_modality text,reserved_modality text,paid_modality text,charge_id uuid,store_order_id uuid,envelope_order_id uuid,paid_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
   create unique index obligations_active_uidx on public.shipment_freight_obligations(customer_id,shipping_date) where status in('due','reserved','paid','company');
   create function public.freight_obligation_ensure(p_customer uuid,p_day date,p_origin text) returns uuid language plpgsql as $$
   declare oid uuid; begin
     select id into oid from public.shipment_freight_obligations where customer_id=p_customer and shipping_date=p_day and status in('due','reserved','paid','company');
     if found then return oid; end if;
     insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values(p_customer,p_day,'due',p_origin) returning id into oid;
     return oid; end $$;
   create function public.freight_obligation_reserve(p_customer uuid,p_day date,p_modality text,p_charge uuid default null,p_store uuid default null,p_envelope uuid default null) returns integer language plpgsql as $$
   declare o record; begin
     perform public.freight_obligation_ensure(p_customer,p_day,p_modality);
     select * into o from public.shipment_freight_obligations where customer_id=p_customer and shipping_date=p_day and status in('due','reserved','paid','company');
     if o.status='due' then
       update public.shipment_freight_obligations set status='reserved',reserved_modality=p_modality,charge_id=p_charge,store_order_id=p_store,envelope_order_id=p_envelope,updated_at=now() where id=o.id;
       return 2000; end if;
     if o.status='reserved' and p_charge is not null and o.charge_id=p_charge then return 2000; end if;
     return 0; end $$;
   create function public.freight_unified_quote(p_customer uuid,p_day date) returns jsonb language sql as $$
     select jsonb_build_object('status',coalesce((select status from public.shipment_freight_obligations where customer_id=p_customer and shipping_date=p_day and status in('due','reserved','paid','company')),'due')) $$;
  `);
  await db.exec(await read('../supabase/migrations/20261228130000_frete_data_envio_chave_unica.sql'));
  await db.exec(`
   create trigger sync_freight_obligation_charge after insert or update of status,freight_amount,freight_period on public.charges
     for each row execute function public.sync_freight_obligation_from_charge();
   create trigger sync_charge_freights_insert after insert on public.charges
     for each row execute function public.sync_charge_freight_items();
   create trigger sync_charge_freights_status after update of status on public.charges
     for each row execute function public.sync_charge_freight_items();
  `);
  const obligation=async(c,day)=>scalar(
    `select coalesce((select status from public.shipment_freight_obligations where customer_id=$1 and shipping_date=$2 and status in('due','reserved','paid','company')),'none')`,[c,day]);

  // Joao: frete 29/12 pago, lote novo hoje com envio 29/12 nao cobra.
  const joao=cust(1);
  await db.query(`insert into public.customers values($1)`,[joao]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-12-29','paid','auction')`,[joao]);
  await db.query(`insert into public.lots(customer_id,status,shipping_date,arremate_value) values($1,'pending_payment','2026-12-29',345)`,[joao]);
  assert.equal(await scalar(`select count(*)::int from public.get_due_freight_shipping_dates($1)`,[joao]),0,
    'lote novo mesma data com frete pago nao gera frete');
  assert.equal(await obligation(joao,'2026-12-29'),'paid');

  // Mesmo cliente, lote com envio 05/01: cobra so 05/01.
  const lotNext=await scalar(`insert into public.lots(customer_id,status,shipping_date,arremate_value) values($1,'pending_payment','2027-01-05',100) returning id`,[joao]);
  assert.equal(await scalar(`select shipping_date::text from public.get_due_freight_shipping_dates($1)`,[joao]),'2027-01-05',
    'data nova cobra so a data nova');
  // Equivalencia com a funcao antiga: periodo = envio - 7.
  assert.equal(await scalar(`select freight_period::text from public.get_due_freight_periods($1)`,[joao]),'2026-12-29');
  const charge=await scalar(`insert into public.charges(customer_id,status,amount) values($1,'pending',100) returning id`,[joao]);
  assert.equal(Number(await scalar(`select public.reserve_charge_freights($1,array[$2]::uuid[])`,[charge,lotNext])),20);
  assert.equal(await scalar(`select shipping_date::text from public.charge_freight_items where charge_id=$1`,[charge]),'2027-01-05',
    'cobranca grava a data de envio que esta pagando');
  assert.equal(await scalar(`select freight_shipping_date::text from public.charges where id=$1`,[charge]),'2027-01-05');
  await db.query(`update public.charges set status='approved',paid_at=now() where id=$1`,[charge]);
  assert.equal(await obligation(joao,'2027-01-05'),'paid','baixa cai na data gravada');
  assert.equal(await obligation(joao,'2026-12-29'),'paid','data anterior intacta');

  // Bruno: Pix gravado para 29/12, lote adiado para 05/01 depois da
  // geracao. A baixa continua em 29/12, nunca pula para 05/01.
  const bruno=cust(2);
  await db.query(`insert into public.customers values($1)`,[bruno]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-12-29','due','auction'),($1,'2027-01-05','due','raffle')`,[bruno]);
  const brunoLot=await scalar(`insert into public.lots(customer_id,status,shipping_date,arremate_value) values($1,'pending_payment','2026-12-29',50) returning id`,[bruno]);
  const brunoCharge=await scalar(`insert into public.charges(customer_id,status,amount,freight_amount,freight_period,freight_shipping_date) values($1,'pending',70,20,'2026-12-22','2026-12-29') returning id`,[bruno]);
  await db.query(`update public.lots set charge_id=$2,shipping_date='2027-01-05' where id=$1`,[brunoLot,brunoCharge]);
  assert.equal(await scalar(`select public.charge_freight_shipping_date($1)::text`,[brunoCharge]),'2026-12-29',
    'data gravada manda, nao o lote adiado');
  await db.query(`update public.charges set status='approved',paid_at=now() where id=$1`,[brunoCharge]);
  assert.equal(await obligation(bruno,'2026-12-29'),'paid','baixa em 29/12');
  assert.equal(await obligation(bruno,'2027-01-05'),'due','05/01 nao recebe a baixa de 29/12');

  // Robson: adiamento parcial de lote nao rouba a obrigacao da origem.
  const robson=cust(3);
  await db.query(`insert into public.customers values($1)`,[robson]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-12-29','paid','auction')`,[robson]);
  await db.query(`insert into public.lots(customer_id,status,shipping_date,arremate_value) select $1,'paid','2026-12-29',30 from generate_series(1,8)`,[robson]);
  await db.query(`update public.lots set shipping_date='2027-01-05' where id=(select id from public.lots where customer_id=$1 limit 1)`,[robson]);
  assert.equal(await obligation(robson,'2026-12-29'),'paid','origem fica com quem ficou');
  assert.equal(await obligation(robson,'2027-01-05'),'due','destino ganha obrigacao propria');

  // Adiamento total: nada resta na origem, credito acompanha.
  const solo=cust(4);
  await db.query(`insert into public.customers values($1)`,[solo]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-12-29','paid','envelope')`,[solo]);
  await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date) values($1,'envelope','2026-12-29')`,[solo]);
  await db.query(`update public.logistics_pending set shipping_date='2027-01-05' where customer_id=$1`,[solo]);
  assert.equal(await obligation(solo,'2026-12-29'),'none');
  assert.equal(await obligation(solo,'2027-01-05'),'paid','credito acompanha quando tudo adia');
 } finally { await db.close(); }
});
