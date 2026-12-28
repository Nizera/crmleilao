import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const read=file=>readFile(new URL(file,import.meta.url),'utf8');

// Caso Bruno Amim/Robson (28/12/2026): adiar um premio para a semana
// seguinte nao pode levar a obrigacao de frete da data de origem se
// ainda ha itens despachaveis nela.
test('Frete: adiamento parcial nao move obrigacao; adiamento total move',async()=>{
 const db=new PGlite();
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const customer='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 try{
  await db.exec(`
   create role service_role; create role anon; create role authenticated;
   create table public.customers(id uuid primary key);
   create table public.lots(id uuid primary key default gen_random_uuid(),customer_id uuid,status text,shipping_date date,shipped_at timestamptz,arremate_value numeric default 30,voucher_amount numeric default 0,created_at timestamptz default now());
   create table public.logistics_pending(id uuid primary key default gen_random_uuid(),customer_id uuid,source_kind text,shipping_date date,cancelled_at timestamptz,created_at timestamptz default now());
   create table public.store_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,payment_status text,fulfillment_status text);
   create table public.store_order_items(id uuid primary key default gen_random_uuid(),order_id uuid,delivery_kind text);
   create table public.shipments(id uuid primary key default gen_random_uuid(),status text);
   create table public.shipment_lots(shipment_id uuid,lot_id uuid);
   create table public.lot_freight_waivers(lot_id uuid,customer_id uuid);
   create table public.shipment_freight_obligations(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text,origin_modality text,created_at timestamptz default now(),updated_at timestamptz default now());
   create function public.freight_obligation_ensure(p_customer uuid,p_day date,p_origin text) returns uuid language plpgsql as $$
   declare oid uuid; begin
     select id into oid from public.shipment_freight_obligations where customer_id=p_customer and shipping_date=p_day and status in('due','reserved','paid','company');
     if found then return oid; end if;
     insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values(p_customer,p_day,'due',p_origin) returning id into oid;
     return oid; end $$;
   create function public.freight_unified_quote(p_customer uuid,p_day date) returns jsonb language sql as $$
     select jsonb_build_object('status',coalesce((select status from public.shipment_freight_obligations where customer_id=p_customer and shipping_date=p_day and status in('due','reserved','paid','company')),'due')) $$;
  `);
  await db.exec(await read('../supabase/migrations/20261228120000_frete_adiamento_parcial.sql'));
  await db.exec(`
   create trigger ensure_raffle_freight_obligation
     after insert or update of shipping_date,cancelled_at on public.logistics_pending
     for each row execute function public.ensure_raffle_freight_obligation();
   insert into public.customers values('${customer}');
  `);
  // 36 itens ficam em 29/12, 1 premio adia para 05/01, frete de 29/12 pago.
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
    values($1,'2026-12-29','paid','auction')`,[customer]);
  await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date,created_at)
    select $1,'raffle','2026-12-29','2026-12-20' from generate_series(1,37)`,[customer]);
  await db.query(`update public.logistics_pending set shipping_date='2027-01-05'
    where id=(select id from public.logistics_pending limit 1)`);
  assert.equal(await scalar(`select status from public.shipment_freight_obligations where customer_id=$1 and shipping_date='2026-12-29'`,[customer]),'paid',
    'obrigacao paga de 29/12 fica em 29/12');
  assert.equal(await scalar(`select status from public.shipment_freight_obligations where customer_id=$1 and shipping_date='2027-01-05'`,[customer]),'due',
    'destino ganha obrigacao propria');
  // Pix avulso sem lote: cobra a data devida mais antiga, nao pula.
  assert.equal(await scalar(`select freight_period::text from public.get_due_freight_periods($1)`,[customer]),'2026-12-29');
  // Adiamento total: nada resta na origem, obrigacao acompanha.
  const solo='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await db.query(`insert into public.customers values($1)`,[solo]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-12-29','paid','raffle')`,[solo]);
  await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date,created_at) values($1,'raffle','2026-12-29','2026-12-20')`,[solo]);
  await db.query(`update public.logistics_pending set shipping_date='2027-01-05' where customer_id=$1`,[solo]);
  assert.equal(await scalar(`select count(*)::int from public.shipment_freight_obligations where customer_id=$1 and shipping_date='2026-12-29' and status='paid'`,[solo]),0);
  assert.equal(await scalar(`select status from public.shipment_freight_obligations where customer_id=$1 and shipping_date='2027-01-05'`,[solo]),'paid',
    'credito acompanha quando tudo adia');
 } finally { await db.close(); }
});
