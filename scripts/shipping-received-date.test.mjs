import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { z } from 'zod';
import { PGlite } from '@electric-sql/pglite';

function loadLots() {
  const exports = {};
  const deps = {
    zod: { z },
    '@/lib/lot-pricing': { lotPricing: () => ({}) },
    '@/lib/dates': { spToday: () => '2026-12-07' },
    '@/lib/settings': { DEFAULT_SETTINGS: {}, renderTemplate: () => '' },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync('src/lib/lots.ts', 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    { exports, Date, console, require: (name) => deps[name] ?? {} },
  );
  return exports;
}

test('TS: item de segunda vai ao envio seguinte; lote corrente segue terça', () => {
  const { nextShippingDate, shippingDateForReceivedDate } = loadLots();
  // Lote corrente na segunda continua sendo a terça de amanhã.
  assert.equal(nextShippingDate('2026-12-07'), '2026-12-08');
  // Elegibilidade do item recebido.
  assert.equal(shippingDateForReceivedDate('2026-12-07'), '2026-12-15', 'segunda pula a terça');
  assert.equal(shippingDateForReceivedDate('2026-12-06'), '2026-12-08', 'domingo entra na terça');
  assert.equal(shippingDateForReceivedDate('2026-12-08'), '2026-12-15', 'terça vai à próxima terça');
  assert.equal(shippingDateForReceivedDate('2026-12-05'), '2026-12-08', 'sábado entra na terça');
  // Véspera de outro dia configurado também pula; demais dias inalterados.
  assert.equal(shippingDateForReceivedDate('2026-12-08', 3), '2026-12-16');
  assert.equal(shippingDateForReceivedDate('2026-12-07', 3), '2026-12-09');
});

test('SQL: elegibilidade segunda/domingo/terça e reparo preservando emitido/cancelado/explícito', async () => {
  const db = new PGlite();
  const id = () => crypto.randomUUID();
  const scalar = async (q, args = []) => Object.values((await db.query(q, args)).rows[0])[0];
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table app_settings(id boolean primary key default true, shipping_weekday int);
      insert into app_settings(shipping_weekday) values(2);
      create or replace function public.next_shipping_date(p_date date)
      returns date language sql stable set search_path='' as $$
        select p_date+case when (w-extract(dow from p_date)::int+7)%7=0 then 7
          else (w-extract(dow from p_date)::int+7)%7 end
        from (select coalesce((select shipping_weekday from public.app_settings where id=true),2)::int w) settings;
      $$;
      create table raffle_campaigns(id uuid primary key, title text, total_numbers int, shipping_date date, created_by uuid);
      create table raffle_prizes(id uuid primary key, campaign_id uuid, title text);
      create table raffle_orders(id uuid primary key, campaign_id uuid, customer_id uuid, status text, numbers int[]);
      create table logistics_pending(id uuid primary key default gen_random_uuid(), customer_id uuid, title text,
        quantity int, reason text, shipping_date date, created_by uuid, source_kind text,
        shipping_declared_value numeric, created_at timestamptz default now(),
        moved_at timestamptz, shipment_id uuid, cancelled_at timestamptz);
      create table raffle_awards(id uuid primary key default gen_random_uuid(), prize_id uuid unique,
        campaign_id uuid, order_id uuid, customer_id uuid, number int, logistics_id uuid,
        result_note text, evidence_url text);
      create table lots(id uuid primary key default gen_random_uuid(), auction_date date,
        shipping_date date, moved_at timestamptz, shipped_at timestamptz, status text,
        customer_id uuid, arremate_value numeric);
      create table shipments(id uuid primary key, status text);
      create table shipment_lots(lot_id uuid, shipment_id uuid);
      create table envelope_catalog(id text primary key, active boolean, price_cents int);
      create table envelope_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
        request_key uuid, kind text, catalog_id text, quantity int, snapshot jsonb,
        amount_cents int, fee_percent numeric, shipping_date date, status text,
        shipment_id uuid, created_at timestamptz default now(), code text);
      create table envelope_units(id uuid primary key default gen_random_uuid(), customer_id uuid,
        order_id uuid, opened_at timestamptz, logistics_id uuid, player text, rarity text);
      create table envelope_events(id bigint generated always as identity, order_id uuid, event text, detail jsonb);
      create table charges(id uuid primary key, customer_id uuid, freight_amount numeric, status text);
      create table store_orders(id uuid primary key, customer_id uuid, freight_amount numeric,
        payment_status text, shipment_id uuid);
    `);

    const customer = id();
    const campaign = id(), explicitCampaign = id(), order = id();
    await db.query(
      "insert into raffle_campaigns values($1,'Sem previsao',100,null,null),($2,'Explicita',100,'2026-12-08',null)",
      [campaign, explicitCampaign],
    );
    await db.query("insert into raffle_orders values($1,$2,$3,'paid',array[1])", [order, campaign, customer]);

    // Casos de reparo: todos criados na segunda 07/12 com envio 08/12.
    const monday = '2026-12-07T15:00:00-03:00';
    const cases = [
      { kind: 'envelope' },                                  // -> 15/12
      { kind: 'raffle' },                                    // -> 15/12
      { kind: 'envelope', shipment: true },                  // emitido: fica
      { kind: 'envelope', cancelled: true },                 // cancelado: fica
      { kind: 'envelope', moved: true },                     // movido/separado: vai ao seguinte
      { kind: 'raffle', explicit: true },                    // data explícita: fica
      { kind: 'envelope', created: '2026-12-06T15:00:00-03:00' }, // domingo: fica
    ];
    const ids = [];
    for (const c of cases) {
      const p = id(); ids.push(p);
      await db.query(
        `insert into logistics_pending(id,customer_id,shipping_date,source_kind,created_at,moved_at,shipment_id,cancelled_at)
         values($1,$2,'2026-12-08',$3,$4,$5,$6,$7)`,
        [p, customer, c.kind, c.created ?? monday,
         c.moved ? monday : null, c.shipment ? id() : null, c.cancelled ? monday : null],
      );
      if (c.kind === 'raffle') {
        await db.query(
          'insert into raffle_awards(id,prize_id,campaign_id,order_id,customer_id,number,logistics_id) values($1,$2,$3,$4,$5,1,$6)',
          [id(), id(), c.explicit ? explicitCampaign : campaign, order, customer, p],
        );
      }
    }
    // Lotes de segunda: livre/movido -> 15/12; vinculado a envio ativo -> fica;
    // vinculado só a envio cancelado -> 15/12.
    const lotFree = id(), lotShipped = id(), lotCancelledShipment = id(), lotMoved = id();
    const shipmentActive = id(), shipmentCancelled = id();
    await db.query("insert into shipments values($1,'pending'),($2,'cancelled')", [shipmentActive, shipmentCancelled]);
    await db.query(
      `insert into lots(id,auction_date,shipping_date,moved_at) values
       ($1,'2026-12-07','2026-12-08',null),($2,'2026-12-07','2026-12-08',null),
       ($3,'2026-12-07','2026-12-08',null),($4,'2026-12-07','2026-12-08',$5)`,
      [lotFree, lotShipped, lotCancelledShipment, lotMoved, monday],
    );
    await db.query('insert into shipment_lots values($1,$2),($3,$4)',
      [lotShipped, shipmentActive, lotCancelledShipment, shipmentCancelled]);

    const migration = fs.readFileSync(
      'supabase/migrations/20261207194000_monday_items_next_shipment.sql', 'utf8');
    await db.exec(migration);
    const movedRepair = fs.readFileSync(
      'supabase/migrations/20261207195000_monday_moved_items_next_shipment.sql', 'utf8');
    await db.exec(movedRepair);

    assert.equal(await scalar("select public.next_shipping_date('2026-12-07')::text"), '2026-12-08',
      'lote corrente na segunda segue terça');
    assert.equal(await scalar("select public.shipping_date_for_received_date('2026-12-07')::text"), '2026-12-15');
    assert.equal(await scalar("select public.shipping_date_for_received_date('2026-12-06')::text"), '2026-12-08');
    assert.equal(await scalar("select public.shipping_date_for_received_date('2026-12-08')::text"), '2026-12-15');

    const expected = ['2026-12-15', '2026-12-15', '2026-12-08', '2026-12-08',
      '2026-12-15', '2026-12-08', '2026-12-08'];
    for (let i = 0; i < ids.length; i++) {
      assert.equal(
        await scalar('select shipping_date::text from logistics_pending where id=$1', [ids[i]]),
        expected[i], `caso ${i}`);
    }
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotFree]), '2026-12-15');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotShipped]), '2026-12-08');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotCancelledShipment]), '2026-12-15');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotMoved]), '2026-12-15');

    // Gatilho de lote novo sem data: leilão de segunda -> envio seguinte;
    // data manual informada é preservada.
    const lotTrigger = id(), lotManual = id();
    await db.query("insert into lots(id,auction_date) values($1,'2026-12-07')", [lotTrigger]);
    await db.query("insert into lots(id,auction_date,shipping_date) values($1,'2026-12-07','2026-12-08')", [lotManual]);
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotTrigger]), '2026-12-15');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotManual]), '2026-12-08');
  } finally {
    await db.close();
  }
});
