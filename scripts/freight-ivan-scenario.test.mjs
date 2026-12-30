import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Cenario Ivan Lopes (30/12/2026): lotes pagos com envio em data ja
// passada, frete dessa data pago/liberado depois, e obrigacao devida
// na semana seguinte. A reconciliacao nao pode transferir o frete
// pago para a data futura enquanto houver mercadoria despachavel na
// data de origem; sem mercadoria, a transferencia legitima continua.
const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const past = `((now() at time zone 'America/Sao_Paulo')::date - 1)`;
const next = `((now() at time zone 'America/Sao_Paulo')::date + 6)`;

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.customers(id uuid primary key default gen_random_uuid());
    create table public.charges(id uuid primary key default gen_random_uuid(),
      customer_id uuid, status text default 'pending', freight_amount numeric default 0);
    create table public.store_orders(id uuid primary key default gen_random_uuid(),
      customer_id uuid, payment_status text default 'pending',
      fulfillment_status text default 'awaiting', freight_amount numeric default 0,
      shipping_date date, shipment_id uuid);
    create table public.store_order_items(id uuid primary key default gen_random_uuid(),
      order_id uuid, delivery_kind text);
    create table public.envelope_orders(id uuid primary key default gen_random_uuid(),
      customer_id uuid, kind text, freight_cents int default 0,
      status text default 'creating', shipping_date date);
    create table public.lots(id uuid primary key default gen_random_uuid(),
      customer_id uuid, status text default 'paid', shipping_date date,
      shipped_at timestamptz, arremate_value numeric default 30,
      voucher_amount numeric default 0);
    create table public.logistics_pending(id uuid primary key default gen_random_uuid(),
      customer_id uuid, title text, reason text, shipping_date date,
      cancelled_at timestamptz, source_kind text, shipment_id uuid,
      created_at timestamptz default now());
    create table public.shipments(id uuid primary key default gen_random_uuid(),
      customer_id uuid, batch_date date, status text default 'pending',
      posted_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz);
    create table public.shipment_lots(shipment_id uuid, lot_id uuid);
    create table public.shipment_freight_obligations(
      id uuid primary key default gen_random_uuid(), customer_id uuid,
      shipping_date date, amount_cents int default 2000, status text default 'due',
      origin_modality text, reserved_modality text, paid_modality text,
      charge_id uuid, store_order_id uuid, envelope_order_id uuid, reason text,
      paid_at timestamptz, consumed_shipment_id uuid, consumed_at timestamptz,
      created_at timestamptz default now(), updated_at timestamptz default now());
    create function public.freight_obligation_sync(uuid,date) returns void
      language sql as $$ select $$;
    create function public.charge_freight_shipping_date(uuid) returns date
      language sql as $$ select null::date $$;
    create function public.available_shipment_freight(uuid,date) returns setof int
      language sql as $$ select 1 where false $$;
    create function public.available_store_freight(uuid,date) returns setof int
      language sql as $$ select 1 where false $$;
    create function public.available_envelope_freight(uuid,date) returns setof int
      language sql as $$ select 1 where false $$;
    create function public.earlier_freight_need(uuid,date) returns boolean
      language sql as $$ select false $$;
    -- Mesma semantica da migration 20261228150000 (producao).
    create function public.freight_dispatchable_count(uuid,date) returns integer
      language sql stable as $$
      select
        (select count(*)::int from public.lots l
          where l.customer_id=$1 and l.shipping_date=$2
            and l.status in('paid','pending_payment') and l.shipped_at is null
            and not exists(select 1 from public.shipment_lots sl
              join public.shipments s on s.id=sl.shipment_id
              where sl.lot_id=l.id and s.status in('released','posted','delivered')))
        + (select count(*)::int from public.logistics_pending p
            where p.customer_id=$1 and p.shipping_date=$2
              and p.cancelled_at is null
              and (p.shipment_id is null or exists(
                select 1 from public.shipments s
                 where s.id=p.shipment_id and s.status in('pending','cancelled'))))
        + (select count(*)::int from public.store_orders so
            where so.customer_id=$1 and so.shipping_date=$2
              and so.payment_status not in('cancelled','expired','failed','refunded')
              and so.fulfillment_status<>'fulfilled'
              and exists(select 1 from public.store_order_items i
                          where i.order_id=so.id and i.delivery_kind='physical')
              and (so.shipment_id is null or exists(
                select 1 from public.shipments s
                 where s.id=so.shipment_id and s.status in('pending','cancelled')))) $$;
  `);
  await db.exec(read('../supabase/migrations/20261214160000_reconciliacao_credito_frete.sql'));
  await db.exec(read('../supabase/migrations/20261214180000_pacotinho_pix_10min_credito_frete.sql'));
  return db;
}

async function ivan(db) {
  const { rows } = await db.query(
    `insert into public.customers default values returning id`);
  const c = rows[0].id;
  await db.exec(`
    insert into public.lots(customer_id,status,shipping_date)
      select '${c}','paid',${past} from generate_series(1,28);
    insert into public.shipment_freight_obligations
      (customer_id,shipping_date,status,paid_modality,paid_at)
      values('${c}',${past},'paid','external',now());
    insert into public.shipment_freight_obligations
      (customer_id,shipping_date,status,origin_modality)
      values('${c}',${next},'due','auction');
  `);
  return c;
}

const states = async (db, c) => (await db.query(
  `select shipping_date::text d,status from public.shipment_freight_obligations
    where customer_id=$1 and status<>'cancelled' order by shipping_date`, [c])).rows;

test('cenario Ivan: frete pago nao migra com mercadoria na data passada', async () => {
  const db = await fixture();
  const c = await ivan(db);
  // Antes da correcao a reconciliacao roubava o credito para a data futura.
  const before = await db.query(`select public.reconcile_freight_credit($1) n`, [c]);
  assert.equal(before.rows[0].n, 1, 'legado reproduz o roubo do credito');

  const db2 = await fixture();
  const c2 = await ivan(db2);
  await db2.exec(read('../supabase/migrations/20261230100000_frete_cenario_ivan.sql'));
  const moved = await db2.query(`select public.reconcile_freight_credit($1) n`, [c2]);
  assert.equal(moved.rows[0].n, 0, 'nenhuma transferencia com mercadoria esperando');
  const rows = await states(db2, c2);
  assert.deepEqual(rows.map(r => r.status), ['paid', 'due'],
    'frete pago fica na data do material; semana seguinte continua devida');
  const quote = await db2.query(
    `select public.freight_unified_quote($1, ${next}) q`, [c2]);
  assert.equal(quote.rows[0].q.status, 'due', 'cotacao futura nao rouba o credito');
});

test('sem mercadoria na origem, credito adiado continua transferindo', async () => {
  const db = await fixture();
  const c = await ivan(db);
  await db.exec(read('../supabase/migrations/20261230100000_frete_cenario_ivan.sql'));
  // Mercadoria saiu/foi adiada: nada despachavel na data passada.
  await db.query(`update public.lots set shipped_at=now() where customer_id=$1`, [c]);
  const moved = await db.query(`select public.reconcile_freight_credit($1) n`, [c]);
  assert.equal(moved.rows[0].n, 1, 'adiamento legitimo transfere uma vez');
  const rows = await states(db, c);
  assert.deepEqual(rows.map(r => r.status), ['paid']);
});
