import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Frete único por envio (08/12/2026): R$20 uma vez por cliente+data,
// embutido na primeira cobrança de qualquer modalidade; rifa pós-corte
// gera obrigação sem cobrar na cota; rifa sozinha bloqueia a etiqueta.
const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261208120000_frete_unico_envio.sql', import.meta.url), 'utf8');

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table customers(id uuid primary key default gen_random_uuid(), name text);
    create table charges(id uuid primary key default gen_random_uuid(), customer_id uuid,
      status text default 'pending', amount numeric default 0, freight_amount numeric default 0,
      freight_period date, external_reference text, description text, created_by uuid,
      paid_at timestamptz, created_at timestamptz default now());
    create table charge_freight_items(charge_id uuid, customer_id uuid, freight_period date,
      freight_amount numeric, first_lot_id uuid, status text);
    create table store_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
      payment_status text default 'pending', fulfillment_status text default 'awaiting',
      freight_amount numeric default 0, shipping_date date, shipment_id uuid,
      paid_at timestamptz, created_at timestamptz default now());
    create table envelope_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
      request_key uuid, kind text, catalog_id text, quantity int default 1,
      snapshot jsonb default '{}', amount_cents int default 0, fee_percent numeric default 0,
      fee_cents int default 0, refunded_cents int default 0,
      status text default 'creating', shipping_date date, shipment_id uuid,
      paid_at timestamptz, created_at timestamptz default now());
    create table envelope_catalog(id text primary key, name text, price_cents int, active boolean default true);
    insert into envelope_catalog values('lendas','Pacote Lendas',5990,true);
    create table envelope_settings(id boolean primary key, fee_percent numeric default 0);
    insert into envelope_settings values(true,0);
    create table envelope_units(id uuid primary key default gen_random_uuid(), order_id uuid,
      rarity text, opened_at timestamptz);
    create table envelope_events(order_id uuid, event text);
    create table logistics_pending(id uuid primary key default gen_random_uuid(), customer_id uuid,
      source_kind text, shipping_date date, shipment_id uuid, cancelled_at timestamptz,
      created_at timestamptz default now());
    create table lots(id uuid primary key default gen_random_uuid(), customer_id uuid,
      status text, shipping_date date, auction_date date, arremate_value numeric default 30,
      voucher_amount numeric default 0, charge_id uuid, created_at timestamptz default now());
    create table lot_freight_waivers(lot_id uuid, customer_id uuid);
    create table shipments(id uuid primary key default gen_random_uuid(), customer_id uuid,
      batch_date date, status text default 'pending', freight_payer text default 'customer',
      content_snapshot jsonb);
    create table shipment_lots(shipment_id uuid, lot_id uuid);
    create function public.charge_freight_shipping_date(p_charge uuid) returns date
      language sql stable set search_path='' as $$
        select freight_period+7 from public.charges where id=p_charge $$;
    create function public.available_shipment_freight(uuid,date) returns table(charge_id uuid)
      language sql stable set search_path='' as $$ select null::uuid where false $$;
    create function public.available_store_freight(uuid,date) returns table(order_id uuid)
      language sql stable set search_path='' as $$ select null::uuid where false $$;
    create function public.available_envelope_freight(uuid,date) returns table(order_id uuid)
      language sql stable set search_path='' as $$ select null::uuid where false $$;
    create function public.shipping_date_for_received_date(date) returns date
      language sql stable set search_path='' as $$ select date '2026-12-15' $$;
    create function public.next_shipping_date(date) returns date
      language sql stable set search_path='' as $$ select date '2026-12-15' $$;
    create function public.envelope_customer_access(uuid) returns jsonb
      language sql stable set search_path='' as $$
        select jsonb_build_object('allowed',true,'sales_enabled',true) $$;
    create function public.is_company_prize_package(uuid) returns boolean
      language sql stable set search_path='' as $$ select true $$;
    create function public.is_company_envelope_package(uuid) returns boolean
      language sql stable set search_path='' as $$ select true $$;
    create function public.claim_shipment_freight(uuid) returns void
      language plpgsql set search_path='' as $$
        begin raise exception 'O frete de R$20 deste envio ainda não foi pago.'; end $$;
    create function public.assert_shipment_freight(uuid) returns void
      language plpgsql set search_path='' as $$
        begin raise exception 'Confira o pagamento do frete antes de pagar esta etiqueta.'; end $$;
    create function public.assert_customer_shipping_ready_for_date(uuid,date) returns void
      language plpgsql set search_path='' as $$ begin end $$;
    create function public.shipping_freight_states(uuid[],date)
      returns table(customer_id uuid,status text)
      language sql stable set search_path='' as $$
        select c,'none'::text from unnest($1) c $$;
    create function public.record_external_freight_payment(uuid,date,text) returns uuid
      language plpgsql set search_path='' as $$
        declare cid uuid;
        begin
          insert into public.charges(customer_id,status,amount,freight_amount,freight_period,paid_at)
          values($1,'approved',20,20,$2-7,now()) returning id into cid;
          return cid;
        end $$;
  `);
  await db.exec(migration);
  const scalar = async (q, args = []) => Object.values((await db.query(q, args)).rows[0])[0];
  const customer = async () => scalar(`insert into customers(name) values('Teste') returning id`);
  const obligation = async (c) => (await db.query(
    `select status,origin_modality,reserved_modality,paid_modality,shipping_date::text
       from shipment_freight_obligations where customer_id=$1 and status<>'cancelled'`, [c])).rows[0];
  return { db, scalar, customer, obligation };
}
// Correção 09/12/2026: Pix dos lotes com frete pago/reservado em outra
// modalidade e lotes em duas datas de envio.
const fixMigration = fs.readFileSync(
  new URL('../supabase/migrations/20261209140000_pix_frete_obrigacao_unificada.sql', import.meta.url), 'utf8');

async function fixtureFix() {
  const f = await fixture();
  await f.db.exec(fixMigration);
  await f.db.exec(`create trigger require_lot_period_freight
    before update of charge_id on lots
    for each row execute function public.require_lot_period_freight()`);
  return f;
}
const lotAt = (scalar, c, day, value = 30) => scalar(
  `insert into lots(customer_id,status,shipping_date,auction_date,arremate_value)
   values($1,'pending_payment',$2,'2026-12-10',$3) returning id`, [c, day, value]);
const chargeFor = (scalar, c) => scalar(`insert into charges(customer_id) values($1) returning id`, [c]);

test('frete pago no pacotinho: Pix dos lotes sem frete vincula', async () => {
  const { db, scalar, customer } = await fixtureFix();
  const c = await customer();
  const order = await scalar(`select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  await db.query(`update envelope_orders set status='paid',paid_at=now() where id=$1`, [order]);
  const lot = await lotAt(scalar, c, '2026-12-15');
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 0);
  const charge = await chargeFor(scalar, c);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 0);
  await db.query(`update lots set charge_id=$2 where id=$1`, [lot, charge]);
  assert.equal(await scalar(`select amount::int from charges where id=$1`, [charge]), 30);
  await db.close();
});

test('frete reservado no pacotinho pendente: Pix dos lotes vincula', async () => {
  const { db, scalar, customer } = await fixtureFix();
  const c = await customer();
  await scalar(`select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  const lot = await lotAt(scalar, c, '2026-12-15');
  const charge = await chargeFor(scalar, c);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 0);
  await db.query(`update lots set charge_id=$2 where id=$1`, [lot, charge]);
  await db.close();
});

test('frete devido: Pix cobra R$20 uma vez e vincula', async () => {
  const { db, scalar, customer } = await fixtureFix();
  const c = await customer();
  const lot = await lotAt(scalar, c, '2026-12-15');
  const charge = await chargeFor(scalar, c);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 20);
  await db.query(`update lots set charge_id=$2 where id=$1`, [lot, charge]);
  assert.equal(await scalar(`select amount::int from charges where id=$1`, [charge]), 50);
  await db.close();
});

test('lotes em duas datas: frete devido das duas datas soma R$40', async () => {
  const { db, scalar, customer } = await fixtureFix();
  const c = await customer();
  const lot1 = await lotAt(scalar, c, '2026-12-15');
  const lot2 = await lotAt(scalar, c, '2026-12-22');
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 2);
  assert.equal(await scalar(`select sum(freight_amount)::int from get_due_freight_periods($1)`, [c]), 40);
  const charge = await chargeFor(scalar, c);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot1, lot2]]), 40);
  await db.query(`update lots set charge_id=$2 where id in ($1,$3)`, [lot1, charge, lot2]);
  assert.equal(await scalar(`select amount::int from charges where id=$1`, [charge]), 100);
  await db.close();
});

test('primeira data paga e segunda devida: cobra só a segunda', async () => {
  const { db, scalar, customer } = await fixtureFix();
  const c = await customer();
  const order = await scalar(`select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  await db.query(`update envelope_orders set status='paid',paid_at=now() where id=$1`, [order]);
  const lot1 = await lotAt(scalar, c, '2026-12-15');
  const lot2 = await lotAt(scalar, c, '2026-12-22');
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 1);
  const charge = await chargeFor(scalar, c);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot1, lot2]]), 20);
  await db.query(`update lots set charge_id=$2 where id in ($1,$3)`, [lot1, charge, lot2]);
  await db.close();
});

test('envelope_shipping_queue_states é volátil (sem 25006)', async () => {
  const { db, scalar } = await fixtureFix();
  assert.equal(await scalar(
    `select provolatile from pg_proc where proname='envelope_shipping_queue_states'`), 'v');
  await db.close();
});
