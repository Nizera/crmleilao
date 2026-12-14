import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Reconciliacao de credito de frete (14/12/2026): frete pago e adiado,
// sem etiqueta postada na origem, libera a proxima data sozinho.
const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261214160000_reconciliacao_credito_frete.sql', import.meta.url), 'utf8');

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table customers(id uuid primary key default gen_random_uuid(), name text);
    create table charges(id uuid primary key default gen_random_uuid(), customer_id uuid,
      status text default 'pending', freight_amount numeric default 0);
    create table store_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
      payment_status text default 'pending', fulfillment_status text default 'awaiting',
      freight_amount numeric default 0, shipping_date date);
    create table store_order_items(id uuid primary key default gen_random_uuid(),
      order_id uuid, delivery_kind text);
    create table envelope_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
      kind text, freight_cents int default 0, status text default 'creating', shipping_date date);
    create table lots(id uuid primary key default gen_random_uuid(), customer_id uuid,
      status text default 'paid', shipping_date date, shipped_at timestamptz);
    create table logistics_pending(id uuid primary key default gen_random_uuid(), customer_id uuid,
      title text, reason text, shipping_date date, cancelled_at timestamptz,
      source_kind text, created_at timestamptz default now());
    create table shipments(id uuid primary key default gen_random_uuid(), customer_id uuid,
      batch_date date, status text default 'pending', posted_at timestamptz,
      delivered_at timestamptz, cancelled_at timestamptz);
    create table shipment_freight_obligations(id uuid primary key default gen_random_uuid(),
      customer_id uuid, shipping_date date, amount_cents int default 2000,
      status text default 'due', origin_modality text, reserved_modality text,
      paid_modality text, charge_id uuid, store_order_id uuid, envelope_order_id uuid,
      reason text, paid_at timestamptz, created_at timestamptz default now(),
      updated_at timestamptz default now());
    create function freight_obligation_sync(uuid,date) returns void language sql as $$ select $$;
    create function charge_freight_shipping_date(uuid) returns date language sql as $$ select null::date $$;
    create function available_shipment_freight(uuid,date) returns setof int language sql as $$ select 1 where false $$;
    create function available_store_freight(uuid,date) returns setof int language sql as $$ select 1 where false $$;
    create function available_envelope_freight(uuid,date) returns setof int language sql as $$ select 1 where false $$;
  `);
  await db.exec(migration);
  return db;
}

const past = `((now() at time zone 'America/Sao_Paulo')::date - 7)`;
const next = `((now() at time zone 'America/Sao_Paulo')::date + 1)`;

async function customer(db, name) {
  const { rows } = await db.query(
    `insert into customers(name) values($1) returning id`, [name]);
  return rows[0].id;
}

test('credito pago e adiado libera a proxima data, sem duplicar', async () => {
  const db = await fixture();
  const c = await customer(db, 'Paulo');
  await db.exec(`
    insert into shipment_freight_obligations(customer_id,shipping_date,status,paid_modality)
      values('${c}',${past},'paid','auction');
    insert into shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
      values('${c}',${next},'due','raffle');
  `);
  const moved = await db.query(`select reconcile_freight_credit($1) n`, [c]);
  assert.equal(moved.rows[0].n, 1);
  const again = await db.query(`select reconcile_freight_credit($1) n`, [c]);
  assert.equal(again.rows[0].n, 0);
  const { rows } = await db.query(
    `select status from shipment_freight_obligations
      where customer_id=$1 and shipping_date=${next} and status<>'cancelled'`, [c]);
  assert.deepEqual(rows.map(r => r.status), ['paid']);
});

test('etiqueta postada na origem consome o credito', async () => {
  const db = await fixture();
  const c = await customer(db, 'Adecio');
  await db.exec(`
    insert into shipment_freight_obligations(customer_id,shipping_date,status,paid_modality)
      values('${c}',${past},'paid','auction');
    insert into shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
      values('${c}',${next},'due','raffle');
    insert into shipments(customer_id,batch_date,status,posted_at)
      values('${c}',${past},'posted',now());
  `);
  const moved = await db.query(`select reconcile_freight_credit($1) n`, [c]);
  assert.equal(moved.rows[0].n, 0);
});

test('reserved em Pix pendente nao e tocado', async () => {
  const db = await fixture();
  const c = await customer(db, 'Felipe');
  await db.exec(`
    insert into shipment_freight_obligations(customer_id,shipping_date,status,paid_modality)
      values('${c}',${past},'paid','auction');
    insert into shipment_freight_obligations(customer_id,shipping_date,status,reserved_modality)
      values('${c}',${next},'reserved','envelope');
  `);
  const moved = await db.query(`select reconcile_freight_credit($1) n`, [c]);
  assert.equal(moved.rows[0].n, 0);
  const { rows } = await db.query(
    `select status from shipment_freight_obligations where customer_id=$1 order by shipping_date`, [c]);
  assert.deepEqual(rows.map(r => r.status), ['paid', 'reserved']);
});

test('premio criado com credito preso libera pelo trigger', async () => {
  const db = await fixture();
  const c = await customer(db, 'Premio');
  await db.exec(`
    insert into shipment_freight_obligations(customer_id,shipping_date,status,paid_modality)
      values('${c}',${past},'paid','auction');
    insert into shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
      values('${c}',${next},'due','raffle');
    insert into logistics_pending(customer_id,title,reason,shipping_date,source_kind)
      values('${c}','Card','premio',${next},'raffle');
  `);
  const { rows } = await db.query(
    `select status from shipment_freight_obligations
      where customer_id=$1 and shipping_date=${next} and status<>'cancelled'`, [c]);
  assert.deepEqual(rows.map(r => r.status), ['paid']);
});

// Migration 14/12 18h: cotacao sem 'due' na data nova transfere o credito
// adiado direto (pacotinho nao cobra frete novo), e Pix de pacotinho ganha
// prazo local de 10 minutos com fila de reconciliacao.
const migration2 = fs.readFileSync(
  new URL('../supabase/migrations/20261214180000_pacotinho_pix_10min_credito_frete.sql', import.meta.url), 'utf8');

async function fixture2() {
  const db = await fixture();
  await db.exec(`
    alter table envelope_orders add column code text, add column pix_claimed_at timestamptz;
    create function earlier_freight_need(uuid,date) returns boolean
      language sql as $$ select false $$;
  `);
  await db.exec(migration2);
  return db;
}

test('cotacao sem due na data nova usa credito adiado e nao cobra frete', async () => {
  const db = await fixture2();
  const c = await customer(db, 'Felipe');
  await db.exec(`
    insert into shipment_freight_obligations(customer_id,shipping_date,status,paid_modality)
      values('${c}',${past},'paid','auction');
  `);
  const { rows } = await db.query(
    `select freight_unified_quote($1, ${next}) q`, [c]);
  assert.equal(rows[0].q.status, 'paid');
  assert.equal(rows[0].q.amount_cents, 0);
  const after = await db.query(
    `select shipping_date::text d,status from shipment_freight_obligations where customer_id=$1`, [c]);
  assert.equal(after.rows.length, 1);
  assert.equal(after.rows[0].status, 'paid');
});

test('credito de envio anterior separado nao e roubado para data futura', async () => {
  const db = await fixture2();
  const c = await customer(db, 'Separado');
  await db.exec(`
    insert into shipment_freight_obligations(customer_id,shipping_date,status,paid_modality)
      values('${c}',${past},'paid','auction');
    insert into shipment_freight_obligations(customer_id,shipping_date,status,reserved_modality)
      values('${c}',${next},'reserved','envelope');
  `);
  const later = `((now() at time zone 'America/Sao_Paulo')::date + 8)`;
  const { rows } = await db.query(
    `select freight_unified_quote($1, ${later}) q`, [c]);
  assert.equal(rows[0].q.status, 'due');
  assert.equal(rows[0].q.amount_cents, 2000);
});

test('pacotinho ganha prazo de 10 minutos e fila prioriza vencidos', async () => {
  const db = await fixture2();
  const c = await customer(db, 'Prazo');
  await db.exec(`
    insert into envelope_orders(customer_id,kind,freight_cents,status,shipping_date)
      values('${c}','pack',2000,'pending',${next});
    update envelope_orders set reservation_expires_at=now()-interval '1 minute'
      where customer_id='${c}';
  `);
  const claimed = await db.query(`select code,status from claim_envelope_reconciliation()`);
  assert.equal(claimed.rows.length, 1);
  const fresh = await db.query(`
    insert into envelope_orders(customer_id,kind,status,shipping_date)
      values('${c}','pack','creating',${next})
    returning extract(epoch from (reservation_expires_at-now()))/60 minutes`);
  assert.ok(Math.abs(fresh.rows[0].minutes - 10) < 0.1);
  await db.exec(`update envelope_orders set status='cancelled' where customer_id='${c}' and status='pending'`);
  const after = await db.query(
    `select status from envelope_orders where customer_id=$1 order by reservation_expires_at`, [c]);
  assert.equal(after.rows[0].status, 'expired');
});
