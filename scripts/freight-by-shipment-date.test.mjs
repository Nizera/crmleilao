import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Frete separado por data de envio (07/12/2026, segunda):
// amanhã 08/12 já pago/incluído não impede pagar o próximo envio 15/12, e
// crédito do envio futuro nunca libera/é consumido pelo envio de amanhã.
test('SQL: crédito de frete amarrado à data do envio', async () => {
  const db = new PGlite();
  const id = () => crypto.randomUUID();
  const scalar = async (q, args = []) => Object.values((await db.query(q, args)).rows[0])[0];
  const quote = async (customer, day) =>
    (await db.query('select public.envelope_freight_quote($1,$2)::text q', [customer, day])).rows[0].q;
  const quoteStatus = async (customer, day) => JSON.parse(await quote(customer, day)).status;
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      -- Relógio da fixture: segunda 07/12/2026, próximo lote terça 08/12.
      create function public.next_shipping_date(p_date date) returns date
        language sql stable set search_path='' as $$ select date '2026-12-08' $$;
      create function public.shipping_date_for_received_date(p_date date) returns date
        language sql stable set search_path='' as $$ select date '2026-12-15' $$;
      create function public.envelope_customer_access(p_customer uuid) returns jsonb
        language sql stable set search_path='' as $$
          select jsonb_build_object('allowed',true,'sales_enabled',true) $$;
      create function public.assert_envelope_shipping_ready(uuid,date,uuid) returns void
        language plpgsql set search_path='' as $$ begin end $$;
      create function public.assert_shipment_raffle_payments(uuid) returns void
        language plpgsql set search_path='' as $$ begin end $$;
      create function public.is_company_envelope_package(uuid) returns boolean
        language sql stable set search_path='' as $$ select false $$;
      create function public.claim_shipment_freight_before_envelopes(p_shipment uuid) returns void
        language plpgsql security definer set search_path='' as $$
        begin
          perform public.claim_shipment_freight_before_prize(p_shipment);
          update public.shipments set freight_payer='customer' where id=p_shipment;
        end $$;
      create function public.assert_shipment_freight_before_envelopes(p_shipment uuid) returns void
        language plpgsql security definer set search_path='' as $$
        begin perform public.assert_shipment_freight_before_prize(p_shipment); end $$;

      create table lots(id uuid primary key default gen_random_uuid(), customer_id uuid,
        status text, shipping_date date, auction_date date, arremate_value numeric default 0,
        voucher_amount numeric default 0, charge_id uuid, created_at timestamptz default now());
      create table customers(id uuid primary key, name text);
      create schema auth;
      create function auth.uid() returns uuid language sql stable set search_path='' as $$
        select nullif(current_setting('test.actor',true),'')::uuid $$;
      create function public.has_staff_write() returns boolean
        language sql stable set search_path='' as $$
          select coalesce(current_setting('test.staff',true),'true')='true' $$;
      create table charges(id uuid primary key default gen_random_uuid(), customer_id uuid,
        code text default 'P-FIXTURE', status text, amount numeric default 0,
        freight_amount numeric default 0, freight_period date,
        external_reference text unique, description text, created_by uuid,
        paid_at timestamptz, created_at timestamptz default now());
      create table charge_freight_items(charge_id uuid, customer_id uuid, freight_period date,
        freight_amount numeric, first_lot_id uuid, status text);
      create function public.sync_charge_freight_items() returns trigger
        language plpgsql security definer set search_path='' as $$
        begin
          if new.freight_amount>0 then
            insert into public.charge_freight_items(charge_id,customer_id,freight_period,freight_amount,status)
            values(new.id,new.customer_id,new.freight_period,new.freight_amount,new.status);
          end if;
          return new;
        end $$;
      create trigger sync_charge_freights_insert after insert on charges
        for each row execute function public.sync_charge_freight_items();
      create table store_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
        code text default 'S-FIXTURE', payment_status text, fulfillment_status text default 'awaiting',
        freight_amount numeric default 0,
        shipping_date date, shipment_id uuid, paid_at timestamptz, created_at timestamptz default now());
      create table store_order_items(order_id uuid, delivery_kind text);
      create table envelope_orders(id uuid primary key default gen_random_uuid(), customer_id uuid,
        request_key uuid, kind text, catalog_id text, quantity int default 1, snapshot jsonb default '{}',
        amount_cents int default 2000, fee_percent numeric default 0, status text default 'creating',
        shipping_date date, shipment_id uuid, code text default 'PAC-FIXTURE',
        created_at timestamptz default now());
      create table envelope_units(id uuid primary key default gen_random_uuid(), customer_id uuid,
        order_id uuid, logistics_id uuid);
      create table envelope_settings(id boolean primary key default true, fee_percent numeric default 0);
      insert into envelope_settings values(true,0);
      create table envelope_catalog(id text primary key, active boolean, price_cents int);
      create table envelope_events(id bigint generated always as identity, order_id uuid, event text, detail jsonb);
      create table logistics_pending(id uuid primary key default gen_random_uuid(), customer_id uuid,
        source_kind text, shipping_date date, shipment_id uuid, cancelled_at timestamptz);
      create table raffle_orders(id uuid primary key, status text);
      create table raffle_awards(id uuid primary key default gen_random_uuid(), logistics_id uuid, order_id uuid);
      create table shipments(id uuid primary key default gen_random_uuid(), customer_id uuid,
        batch_date date, status text default 'pending', content_snapshot jsonb, freight_payer text);
      create table shipment_lots(shipment_id uuid, lot_id uuid);
      create table shipment_freight_usage(charge_id uuid primary key, shipment_id uuid unique,
        customer_id uuid, created_at timestamptz default now());
      create table shipment_store_freight_usage(order_id uuid primary key, shipment_id uuid unique, customer_id uuid);
      create table lot_freight_waivers(lot_id uuid, customer_id uuid);
    `);

    const envelopeItem = async (customer, day, shipment = null) => {
      const item = id();
      await db.query(
        "insert into logistics_pending(id,customer_id,source_kind,shipping_date,shipment_id) values($1,$2,'envelope',$3,$4)",
        [item, customer, day, shipment]);
      return item;
    };
    const envelopeFreight = async (customer, day, status = 'paid') => {
      const order = id();
      await db.query(
        "insert into envelope_orders(id,customer_id,request_key,kind,status,shipping_date) values($1,$2,$3,'freight',$4,$5)",
        [order, customer, id(), status, day]);
      return order;
    };

    // --- Leonardo: lote R$0 de 08/12 já no envio liberado; pacotinho de
    // segunda em 15/12 fora dele. Nada é mexido pela migration.
    const leo = id(), leoShipment = id(), leoLot = id();
    await db.query("insert into shipments(id,customer_id,batch_date,status,freight_payer) values($1,$2,'2026-12-08','released','company')", [leoShipment, leo]);
    await db.query("insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value) values($1,$2,'paid','2026-12-08','2026-12-04',0)", [leoLot, leo]);
    await db.query('insert into shipment_lots values($1,$2)', [leoShipment, leoLot]);
    await envelopeItem(leo, '2026-12-08', leoShipment);
    const leoMondayItem = await envelopeItem(leo, '2026-12-15');
    assert.equal(await scalar('select count(*)::int from lots where customer_id=$1 and shipping_date=$2', [leo, '2026-12-15']), 0,
      'Leonardo não tem lote em 15/12');

    // --- Amanhã pago + pagar futuro: crédito de cobrança de 08/12 libera
    // amanhã, 15/12 continua devido e pode ser pago separadamente.
    const both = id();
    await envelopeItem(both, '2026-12-08');
    const bothFutureItem = await envelopeItem(both, '2026-12-15');
    const bothCharge = id(), bothLot = id();
    await db.query("insert into charges(id,customer_id,status,freight_amount,freight_period,paid_at) values($1,$2,'approved',20,'2026-12-01',now())", [bothCharge, both]);
    await db.query("insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value,charge_id) values($1,$2,'paid','2026-12-08','2026-12-04',50,$3)", [bothLot, both, bothCharge]);
    // Lote já vinculado ao envio de amanhã não torna 15/12 "incluído".
    const bothShipment08 = id();
    await db.query("insert into shipments(id,customer_id,batch_date) values($1,$2,'2026-12-08')", [bothShipment08, both]);
    await db.query('insert into shipment_lots values($1,$2)', [bothShipment08, bothLot]);

    // --- Só itens de segunda.
    const mondayOnly = id();
    await envelopeItem(mondayOnly, '2026-12-15');

    // --- Crédito futuro não libera amanhã.
    const futureOnly = id();
    await envelopeItem(futureOnly, '2026-12-08');
    await envelopeItem(futureOnly, '2026-12-15');
    const futureFreight = await envelopeFreight(futureOnly, '2026-12-15');

    // --- Ernane: pacotinhos elegíveis amanhã, sem lote/rifa/crédito.
    const ernane = id();
    await envelopeItem(ernane, '2026-12-08');
    await envelopeItem(ernane, '2026-12-08');

    // --- Alan: lote pago de amanhã inclui o frete de amanhã; o de 15/12
    // continua devido (lote de terça não inclui o envio seguinte).
    const alan = id();
    await envelopeItem(alan, '2026-12-08');
    await envelopeItem(alan, '2026-12-15');
    await db.query("insert into lots(customer_id,status,shipping_date,auction_date,arremate_value) values($1,'paid','2026-12-08','2026-12-04',60)", [alan]);

    // --- Cobrança de lote de segunda: crédito pretendido 15/12.
    const chargeFuture = id();
    await envelopeItem(chargeFuture, '2026-12-08');
    const mondayLot = id(), futureCharge = id();
    await db.query("insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value,created_at) values($1,$2,'pending_payment','2026-12-08','2026-12-04',30,'2026-12-04')", [id(), chargeFuture]);
    await db.query("insert into charges(id,customer_id,status,freight_amount,freight_period,paid_at) values($1,$2,'approved',20,'2026-12-01',now())", [futureCharge, chargeFuture]);
    await db.query("insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value,charge_id,created_at) values($1,$2,'paid','2026-12-15','2026-12-07',30,$3,'2026-12-07')", [mondayLot, chargeFuture, futureCharge]);

    // --- Loja: crédito futuro não zera amanhã; legado sem data preservado.
    const storeFuture = id();
    await envelopeItem(storeFuture, '2026-12-08');
    await db.query("insert into store_orders(customer_id,payment_status,freight_amount,shipping_date,paid_at) values($1,'paid',20,'2026-12-15',now())", [storeFuture]);
    const storeLegacy = id();
    await envelopeItem(storeLegacy, '2026-12-08');
    await db.query("insert into store_orders(customer_id,payment_status,freight_amount,shipping_date,paid_at) values($1,'paid',20,null,now())", [storeLegacy]);

    // --- Crédito antigo acumulado continua valendo para amanhã.
    const accumulated = id();
    await envelopeItem(accumulated, '2026-12-08');
    const oldCharge = id();
    await db.query("insert into charges(id,customer_id,status,freight_amount,freight_period,paid_at) values($1,$2,'approved',20,'2026-11-24',now())", [oldCharge, accumulated]);
    const oldLot = id(), oldShipment = id();
    await db.query("insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value,charge_id) values($1,$2,'paid','2026-12-01','2026-11-27',30,$3)", [oldLot, accumulated, oldCharge]);
    await db.query("insert into shipments(id,customer_id,batch_date,status) values($1,$2,'2026-12-01','released')", [oldShipment, accumulated]);
    await db.query('insert into shipment_lots values($1,$2)', [oldShipment, oldLot]);

    // --- Pendências separadas por data.
    const pendingFuture = id();
    await envelopeItem(pendingFuture, '2026-12-08');
    await envelopeItem(pendingFuture, '2026-12-15');
    await envelopeFreight(pendingFuture, '2026-12-15', 'pending');
    const pendingTomorrow = id();
    await envelopeItem(pendingTomorrow, '2026-12-08');
    await envelopeItem(pendingTomorrow, '2026-12-15');
    await envelopeFreight(pendingTomorrow, '2026-12-08', 'pending');

    // --- Reparo dos pedidos de segunda com data antiga.
    const repairCustomer = id(), repairShipment = id();
    await db.query("insert into shipments(id,customer_id,batch_date,status) values($1,$2,'2026-12-08','released')", [repairShipment, repairCustomer]);
    const repairCases = [
      { kind: 'pack', status: 'paid', created: '2026-12-07T15:00:00-03:00', expected: '2026-12-15' },
      { kind: 'pack', status: 'pending', created: '2026-12-07T15:00:00-03:00', expected: '2026-12-15' },
      { kind: 'pack', status: 'expired', created: '2026-12-07T15:00:00-03:00', expected: '2026-12-08' },
      { kind: 'freight', status: 'paid', created: '2026-12-07T15:00:00-03:00', expected: '2026-12-08' },
      { kind: 'pack', status: 'paid', created: '2026-12-06T15:00:00-03:00', expected: '2026-12-08' },
      { kind: 'pack', status: 'paid', created: '2026-12-07T15:00:00-03:00', shipment: repairShipment, expected: '2026-12-08' },
    ];
    const repairIds = [];
    for (const c of repairCases) {
      const order = id(); repairIds.push(order);
      await db.query(
        'insert into envelope_orders(id,customer_id,request_key,kind,status,shipping_date,shipment_id,created_at) values($1,$2,$3,$4,$5,$6,$7,$8)',
        [order, repairCustomer, id(), c.kind, c.status, '2026-12-08', c.shipment ?? null, c.created]);
    }

    // --- Francisco: recibo externo do envio de 08/12 criado pela fórmula
    // antiga (período 08/12), ainda não consumido.
    const francisco = id(), franciscoReceipt = id();
    await db.query("insert into customers(id,name) values($1,'Francisco Fixture')", [francisco]);
    await db.query(
      "insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value) values($1,$2,'paid','2026-12-08','2026-12-04',100)",
      [id(), francisco]);
    await db.query(
      `insert into charges(id,customer_id,status,amount,freight_amount,freight_period,external_reference,description)
       values($1,$2,'approved',20,20,'2026-12-08',$3,'Frete pago por fora: confirmado pela equipe')`,
      [franciscoReceipt, francisco, `manual_freight_${francisco}_2026-12-08`]);

    // Vizinho com recibo antigo já consumido: reparo não reescreve.
    const externalNeighbor = id(), neighborReceipt = id(), neighborShipment = id();
    await db.query("insert into customers(id,name) values($1,'Vizinho Fixture')", [externalNeighbor]);
    await db.query(
      "insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value) values($1,$2,'paid','2026-12-08','2026-12-04',100)",
      [id(), externalNeighbor]);
    await db.query(
      `insert into charges(id,customer_id,status,amount,freight_amount,freight_period,external_reference,description)
       values($1,$2,'approved',20,20,'2026-12-08',$3,'Frete pago por fora: confirmado pela equipe')`,
      [neighborReceipt, externalNeighbor, `manual_freight_${externalNeighbor}_2026-12-08`]);
    await db.query(
      "insert into shipments(id,customer_id,batch_date,status) values($1,$2,'2026-12-08','released')",
      [neighborShipment, externalNeighbor]);
    await db.query(
      'insert into shipment_freight_usage(charge_id,shipment_id,customer_id) values($1,$2,$3)',
      [neighborReceipt, neighborShipment, externalNeighbor]);

    // Recibo antigo não consumido, com descrição no formato anterior.
    const externalOld = id(), oldReceipt = id();
    await db.query("insert into customers(id,name) values($1,'Antigo Fixture')", [externalOld]);
    await db.query(
      "insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value) values($1,$2,'paid','2026-11-10','2026-11-06',100)",
      [id(), externalOld]);
    await db.query(
      `insert into charges(id,customer_id,status,amount,freight_amount,freight_period,external_reference,description)
       values($1,$2,'approved',20,20,'2026-11-10',$3,'Frete R$20 pago por fora, confirmado pelo administrador')`,
      [oldReceipt, externalOld, `manual_freight_${externalOld}_2026-11-10`]);

    const migration = fs.readFileSync(
      'supabase/migrations/20261207203000_freight_credit_by_shipment_date.sql', 'utf8');
    await db.exec(migration);
    // Idempotente: rodar de novo não muda o reparo nem quebra funções.
    await db.exec(migration);
    const externalMigration = fs.readFileSync(
      'supabase/migrations/20261207212000_external_freight_period.sql', 'utf8');
    await db.exec(externalMigration);
    await db.exec(externalMigration);

    assert.equal(await scalar('select freight_period::text from charges where id=$1', [franciscoReceipt]),
      '2026-12-01', 'recibo do Francisco reparado para o período de 01/12');
    assert.equal(await scalar('select freight_period::text from charge_freight_items where charge_id=$1', [franciscoReceipt]),
      '2026-12-01', 'item do recibo reparado junto');
    assert.equal(await scalar('select freight_period::text from charges where id=$1', [neighborReceipt]),
      '2026-12-08', 'recibo já consumido preservado');
    assert.equal(await scalar('select freight_period::text from charges where id=$1', [oldReceipt]),
      '2026-11-03', 'recibo antigo não consumido reparado');
    await db.query("select public.assert_customer_shipping_ready_for_date($1,'2026-12-08')", [francisco]);
    assert.equal(
      await scalar("select public.record_external_freight_payment($1,'2026-12-08','Frete recebido por fora')", [francisco]),
      franciscoReceipt, 'retry devolve o mesmo recibo');
    assert.equal(await scalar(
      "select count(*)::int from charges where customer_id=$1 and external_reference like 'manual_freight_%'",
      [francisco]), 1, 'retry não duplica recibo');

    // Liberação nova do envio atual grava o período anterior; liberação
    // do futuro grava o período do futuro e não libera amanhã.
    const externalCurrent = id(), externalFuture = id();
    await db.query("insert into customers(id,name) values($1,'Atual Fixture'),($2,'Futuro Fixture')",
      [externalCurrent, externalFuture]);
    await db.query(
      "insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value) values($1,$2,'paid','2026-12-08','2026-12-04',100),($3,$4,'paid','2026-12-15','2026-12-09',100)",
      [id(), externalCurrent, id(), externalFuture]);
    const currentReceipt = await scalar(
      "select public.record_external_freight_payment($1,'2026-12-08','Frete recebido por fora')",
      [externalCurrent]);
    assert.equal(await scalar('select freight_period::text from charges where id=$1', [currentReceipt]), '2026-12-01');
    const futureReceipt = await scalar(
      "select public.record_external_freight_payment($1,'2026-12-15','Frete recebido por fora')",
      [externalFuture]);
    assert.equal(await scalar('select freight_period::text from charges where id=$1', [futureReceipt]), '2026-12-08');
    assert.equal(await scalar(
      "select count(*)::int from public.available_shipment_freight($1,'2026-12-08')", [externalFuture]), 0,
      'recibo futuro não libera amanhã');
    assert.equal(await scalar(
      "select count(*)::int from public.available_shipment_freight($1,'2026-12-15')", [externalFuture]), 1);

    // Pix pendente do envio atual bloqueia liberação externa da mesma data;
    // Pix do futuro não bloqueia o atual.
    const externalPending = id();
    await db.query("insert into customers(id,name) values($1,'Pendente Fixture')", [externalPending]);
    await db.query(
      "insert into lots(id,customer_id,status,shipping_date,auction_date,arremate_value) values($1,$2,'paid','2026-12-08','2026-12-04',100)",
      [id(), externalPending]);
    await db.query(
      "insert into charges(customer_id,status,amount,freight_amount,freight_period) values($1,'pending',20,20,'2026-12-08')",
      [externalPending]);
    const pendingFutureReceipt = await scalar(
      "select public.record_external_freight_payment($1,'2026-12-08','Frete recebido por fora')",
      [externalPending]);
    assert.ok(pendingFutureReceipt, 'Pix futuro não bloqueia liberação atual');
    const externalPendingCurrent = id();
    await db.query("insert into customers(id,name) values($1,'Pendente Atual Fixture')", [externalPendingCurrent]);
    await db.query(
      "insert into charges(customer_id,status,amount,freight_amount,freight_period) values($1,'pending',20,20,'2026-12-01')",
      [externalPendingCurrent]);
    await assert.rejects(
      db.query("select public.record_external_freight_payment($1,'2026-12-08','Frete recebido por fora')",
        [externalPendingCurrent]),
      /Pix de frete em aberto/);

    for (let i = 0; i < repairCases.length; i++) {
      assert.equal(await scalar('select shipping_date::text from envelope_orders where id=$1', [repairIds[i]]),
        repairCases[i].expected, `reparo caso ${i}`);
    }
    // Leonardo intacto.
    assert.equal(await scalar('select status from shipments where id=$1', [leoShipment]), 'released');
    assert.equal(await scalar('select shipping_date::text from logistics_pending where id=$1', [leoMondayItem]), '2026-12-15');
    assert.equal(await scalar('select shipment_id from logistics_pending where id=$1', [leoMondayItem]), null);

    // Cotações por data.
    assert.equal(await quoteStatus(both, '2026-12-08'), 'paid', 'amanhã pago');
    assert.equal(await quoteStatus(both, '2026-12-15'), 'due', 'futuro devido mesmo com amanhã pago');
    assert.equal(await quoteStatus(mondayOnly, '2026-12-15'), 'due', 'só segunda devido em 15/12');
    assert.equal(await quoteStatus(futureOnly, '2026-12-08'), 'due', 'crédito futuro não libera amanhã');
    assert.equal(await quoteStatus(futureOnly, '2026-12-15'), 'paid', 'crédito futuro libera a própria data');
    assert.equal(await quoteStatus(ernane, '2026-12-08'), 'due', 'Ernane devido');
    assert.equal(await quoteStatus(alan, '2026-12-08'), 'included', 'Alan incluído amanhã');
    assert.equal(await quoteStatus(alan, '2026-12-15'), 'due', 'Alan futuro devido');
    assert.equal(await quoteStatus(chargeFuture, '2026-12-08'), 'included', 'pacotinho vai com o lote de amanhã');
    assert.equal(await scalar("select count(*)::int from public.available_shipment_freight($1,'2026-12-08')", [chargeFuture]), 0);
    assert.equal(await scalar("select count(*)::int from public.available_shipment_freight($1,'2026-12-15')", [chargeFuture]), 1);
    assert.equal(await scalar('select count(*)::int from public.get_due_freight_periods($1)', [chargeFuture]), 1,
      'frete do lote de amanhã continua devido');
    assert.equal(await quoteStatus(storeFuture, '2026-12-08'), 'due', 'loja futura não libera amanhã');
    assert.equal(await quoteStatus(storeLegacy, '2026-12-08'), 'paid', 'legado sem data preservado');
    assert.equal(await quoteStatus(accumulated, '2026-12-08'), 'paid', 'crédito antigo acumulado preservado');
    assert.equal(await quoteStatus(pendingFuture, '2026-12-08'), 'due', 'pendência futura não bloqueia amanhã');
    assert.equal(await quoteStatus(pendingFuture, '2026-12-15'), 'awaiting');
    assert.equal(await quoteStatus(pendingTomorrow, '2026-12-08'), 'awaiting');
    assert.equal(await quoteStatus(pendingTomorrow, '2026-12-15'), 'due', 'pendência de amanhã não bloqueia o futuro');

    // Estado da fila por data.
    const state = async (customer, day) =>
      (await db.query('select status from public.shipping_freight_states($1::uuid[],$2)', [[customer], day])).rows[0].status;
    assert.notEqual(await state(futureOnly, '2026-12-08'), 'paid', 'fila de amanhã não liberada por crédito futuro');
    assert.equal(await state(chargeFuture, '2026-12-08'), 'due', 'lote de amanhã devido apesar do crédito futuro');
    assert.equal(await state(futureOnly, '2026-12-15'), 'paid');
    assert.equal(await state(accumulated, '2026-12-08'), 'paid');

    // Pagar o futuro com amanhã já pago, sem duplicar a mesma data.
    const futureOrder = await scalar("select public.create_envelope_freight_order($1,$2,'2026-12-15')", [both, id()]);
    assert.equal(await scalar('select shipping_date::text from envelope_orders where id=$1', [futureOrder]), '2026-12-15');
    const duplicate = await scalar("select public.create_envelope_freight_order($1,$2,'2026-12-15')", [both, id()]);
    assert.equal(duplicate, futureOrder, 'mesma data não duplica cobrança');
    await assert.rejects(
      db.query("select public.create_envelope_freight_order($1,$2,'2026-12-08')", [mondayOnly, id()]),
      /nesta data/, 'só segunda não paga frete de amanhã');
    const mondayOrder = await scalar("select public.create_envelope_freight_order($1,$2,'2026-12-15')", [mondayOnly, id()]);
    assert.ok(mondayOrder);

    // Consumo separado: envio de amanhã consome a cobrança de 08/12 e não
    // toca no frete de 15/12; envio de 15/12 consome o frete de 15/12.
    await db.query("update envelope_orders set status='paid' where id=$1", [futureOrder]);
    await db.query('select public.claim_shipment_freight($1)', [bothShipment08]);
    assert.equal(await scalar('select shipment_id from envelope_orders where id=$1', [futureOrder]), null,
      'frete futuro intacto após emissão de amanhã');
    assert.equal(await scalar('select count(*)::int from shipment_freight_usage where charge_id=$1 and shipment_id=$2',
      [bothCharge, bothShipment08]), 1);
    const bothShipment15 = id();
    await db.query("insert into shipments(id,customer_id,batch_date) values($1,$2,'2026-12-15')", [bothShipment15, both]);
    await db.query('update logistics_pending set shipment_id=$1 where id=$2', [bothShipment15, bothFutureItem]);
    await db.query('select public.claim_shipment_freight($1)', [bothShipment15]);
    assert.equal(await scalar('select shipment_id from envelope_orders where id=$1', [futureOrder]), bothShipment15);
    await db.query('select public.assert_shipment_freight($1)', [bothShipment15]);

    // Crédito futuro não é consumido pelo envio de amanhã.
    const futureShipment08 = id();
    await db.query("insert into shipments(id,customer_id,batch_date) values($1,$2,'2026-12-08')", [futureShipment08, futureOnly]);
    await assert.rejects(db.query('select public.claim_shipment_freight($1)', [futureShipment08]),
      /ainda não foi pago/);
    assert.equal(await scalar('select shipment_id from envelope_orders where id=$1', [futureFreight]), null,
      'crédito futuro não consumido por amanhã');
  } finally {
    await db.close();
  }
});
