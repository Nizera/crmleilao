import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const FROM = '2099-11-17'; // terça
const TO = '2099-11-24'; // terça seguinte

test('relatório adia itens vinculados e sem vínculo, multi-cliente e multi-tipo, atomicamente', async () => {
  const db = new PGlite();
  const id = () => crypto.randomUUID();
  const c1 = id(), c2 = id();
  const ship1 = id(), ship2 = id(), shipPosted = id();
  const lotLinked = id(), lotFree = id(), lotNeighbor = id(), lotPosted = id();
  const raffle = id(), envelope = id(), replacement = id();
  const storeLinked = id(), storeFree = id();
  const scalar = async (q, args = []) => Object.values((await db.query(q, args)).rows[0])[0];
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$select '11111111-1111-4111-8111-111111111111'::uuid$$;
      create function has_staff_write() returns boolean language sql stable
        as $$select coalesce(current_setting('test.staff', true), 'false') = 'true'$$;
      create function next_shipping_date(p_date date) returns date language sql immutable as $$
        select p_date + case when (2 - extract(dow from p_date)::int + 7) % 7 = 0 then 7
          else (2 - extract(dow from p_date)::int + 7) % 7 end $$;
      create function shipping_date_for_received_date(p_date date) returns date language sql immutable as $$
        select case when public.next_shipping_date(p_date) = p_date + 1
          then public.next_shipping_date(p_date) + 7 else public.next_shipping_date(p_date) end $$;
      create function assert_customer_shipping_ready_for_date(uuid, date) returns void language sql as $$select$$;
      create function assert_store_shipping_ready(uuid, date) returns void language sql as $$select$$;
      create function store_shipment_declared_value(uuid, numeric) returns numeric language sql as $$select $2$$;
      create function raffle_only_package(uuid, date, uuid) returns boolean language sql as $$select false$$;
      create function is_company_prize_package(uuid) returns boolean language sql as $$select false$$;
      create function assert_shipment_raffle_payments(uuid) returns void language sql as $$select$$;
      create table customers(id uuid primary key);
      create table shipments(id uuid primary key, code text, customer_id uuid, batch_date date,
        status text, content_snapshot jsonb, insurance_value numeric, created_at timestamptz default now());
      create table lots(id uuid primary key, code text, customer_id uuid, status text,
        shipping_date date, auction_date date, shipped_at timestamptz, moved_at timestamptz,
        arremate_value numeric default 10, voucher_amount numeric default 0);
      create table shipment_lots(shipment_id uuid, lot_id uuid, primary key (shipment_id, lot_id));
      create table logistics_pending(id uuid primary key, code text, customer_id uuid, source_kind text,
        shipping_date date, shipment_id uuid, cancelled_at timestamptz, moved_at timestamptz,
        moved_by uuid, shipping_declared_value numeric default 5);
      create table store_orders(id uuid primary key, code text, customer_id uuid, payment_status text,
        fulfillment_status text, shipment_id uuid, boxed_at timestamptz, handled_by uuid,
        shipping_declared_value numeric default 20, created_at timestamptz default now(),
        updated_at timestamptz default now());
      create table store_order_items(id uuid primary key, order_id uuid, delivery_kind text);
      create table envelope_units(id uuid primary key, logistics_id uuid, order_id uuid);
      create table envelope_orders(id uuid primary key, status text);
      create table raffle_awards(logistics_id uuid, order_id uuid);
      create table raffle_orders(id uuid primary key, status text);
      grant usage on schema public, auth to authenticated;
    `);
    const migration = await readFile('supabase/migrations/20261207200000_report_postpone_linked_items.sql', 'utf8');
    await db.exec(migration);
    await db.exec(migration); // idempotente
    const unmovedMigration = await readFile('supabase/migrations/20261207201000_postpone_items_unmoved.sql', 'utf8');
    await db.exec(unmovedMigration);
    await db.exec(unmovedMigration); // idempotente
    await db.exec(`alter table envelope_orders add column kind text, add column quantity int,
      add column amount_cents int, add column fee_cents int, add column refunded_cents int,
      add column created_at timestamptz, add column paid_at timestamptz;
      alter table envelope_units add column rarity text, add column opened_at timestamptz;`);
    const bugfix = await readFile('supabase/migrations/20261207210000_report_dashboard_bugfix.sql', 'utf8');
    await db.exec(bugfix);
    await db.exec(bugfix); // idempotente
    await db.exec(`alter table envelope_orders add column customer_id uuid;
      alter table envelope_units add column customer_id uuid;
      alter table raffle_orders add column customer_id uuid;
      alter table raffle_awards add column customer_id uuid;`);
    await db.exec('create function reconcile_lot_items(uuid,jsonb,boolean) returns void language sql as $$select$$');
    const hardening = await readFile('supabase/migrations/20261207211000_report_movement_hardening.sql', 'utf8');
    await db.exec(hardening);
    await db.exec(hardening); // idempotente

    await db.query('insert into customers values ($1), ($2)', [c1, c2]);
    const snapshot1 = JSON.stringify({
      lots: [{ id: lotLinked, value: 10 }, { id: lotNeighbor, value: 10 }],
      logistics: [{ id: raffle, value: 5 }],
      store: [{ id: storeLinked, value: 20 }],
      declared_value: 45,
    });
    await db.query(
      `insert into shipments(id, code, customer_id, batch_date, status, content_snapshot, insurance_value)
       values ($1,'E1',$3,$5,'released',$6,45), ($2,'E2',$4,$5,'pending',null,10), ($7,'E3',$3,$5,'posted',null,10)`,
      [ship1, ship2, c1, c2, FROM, snapshot1, shipPosted]);
    for (const [lot, customer, code, moved] of [
      [lotLinked, c1, 'L-VINC', true], [lotFree, c2, 'L-LIVRE', false],
      [lotNeighbor, c1, 'L-VIZINHO', true], [lotPosted, c1, 'L-POSTADO', true],
    ]) {
      await db.query(
        `insert into lots(id, code, customer_id, status, shipping_date, auction_date, moved_at)
         values ($1,$2,$3,'paid',$4,'2099-11-10',case when $5 then now() end)`, [lot, code, customer, FROM, moved]);
    }
    await db.query('insert into shipment_lots values ($1,$2), ($1,$3), ($4,$5)',
      [ship1, lotLinked, lotNeighbor, shipPosted, lotPosted]);
    for (const [issue, kind, customer, shipment, moved] of [
      [raffle, 'raffle', c1, ship1, true], [envelope, 'envelope', c2, ship2, true],
      [replacement, 'replacement', c2, null, false],
    ]) {
      await db.query(
        `insert into logistics_pending(id, code, customer_id, source_kind, shipping_date, shipment_id, moved_at, moved_by)
         values ($1,$2,$3,$4,$5,$6,case when $7 then now() end,case when $7 then $3::uuid end)`,
        [issue, kind.toUpperCase(), customer, kind, FROM, shipment, moved]);
    }
    for (const [order, customer, shipment, moved] of [[storeLinked, c1, ship1, true], [storeFree, c2, null, false]]) {
      await db.query(
        `insert into store_orders(id, code, customer_id, payment_status, fulfillment_status, shipment_id, boxed_at, handled_by)
         values ($1,$2,$3,'paid',case when $5 then 'processing' else 'awaiting' end,$4,
                 case when $5 then now() end,case when $5 then $3::uuid end)`,
        [order, 'LJ-' + order.slice(0, 4), customer, shipment, moved]);
      await db.query('insert into store_order_items values ($1,$2,$3)', [id(), order, 'physical']);
    }
    await db.query('update store_orders set shipping_date=$2 where id=$1', [storeFree, FROM]);
    // Loja nova: comprada na segunda nasce no envio seguinte; domingo, na terça.
    const mondayStore = id(), sundayStore = id();
    await db.query(
      `insert into store_orders(id, code, customer_id, payment_status, fulfillment_status, created_at)
       values ($1,'LJ-SEG',$3,'paid','awaiting','2026-12-07T15:00:00-03:00'),
              ($2,'LJ-DOM',$3,'paid','awaiting','2026-12-06T15:00:00-03:00')`,
      [mondayStore, sundayStore, c2]);
    assert.equal(await scalar('select shipping_date::text from store_orders where id=$1', [mondayStore]), '2026-12-15');
    assert.equal(await scalar('select shipping_date::text from store_orders where id=$1', [sundayStore]), '2026-12-08');
    await db.query('delete from store_orders where id in ($1,$2)', [mondayStore, sundayStore]);

    const postpone = (lots, issues, store, reason = 'Item não encontrado na embalagem', responsible = 'Maria Estoque', requestId = null) =>
      db.query('select postpone_report_items($1::uuid[],$2::uuid[],$3::uuid[],$4,$5,$6::uuid) result',
        [lots, issues, store, reason, responsible, requestId]);

    await db.exec("set role authenticated; select set_config('test.staff','false',false)");
    await assert.rejects(postpone([lotLinked], [], []), /Acesso negado/);
    await db.exec("select set_config('test.staff','true',false)");
    await assert.rejects(postpone([lotLinked], [], [], '  '), /motivo/);
    await assert.rejects(postpone([lotLinked], [], [], 'Motivo válido', ''), /responsável/);
    await assert.rejects(postpone([], [], []), /1 a 100/);
    await assert.rejects(postpone([lotLinked, lotLinked], [], []), /diferentes/);
    await assert.rejects(postpone([id()], [], []), /não foi encontrado/);

    // Item postado no lote: recusa sem movimentação parcial.
    await assert.rejects(postpone([lotFree, lotPosted], [], []), /já foi postado/);
    await db.exec('reset role');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotFree]), FROM);
    assert.equal(Number(await scalar('select count(*) from report_shipment_postponements')), 0);
    await db.exec('set role authenticated');

    const requestId = id();
    const result = (await postpone(
      [lotLinked, lotFree], [raffle, envelope, replacement], [storeLinked, storeFree],
      'Item não encontrado na embalagem', 'Maria Estoque', requestId,
    )).rows[0].result;
    assert.equal(result.postponed, 7);
    assert.equal(result.linked, 4); // lote, rifa, pacotinho e loja vinculados
    // Loja sem vínculo deriva a data atual da criação; os demais partem de FROM.
    assert.ok(result.items.filter(item => item.id !== storeFree)
      .every(item => item.to_day === TO && item.from_day === FROM));
    const freeStore = result.items.find(item => item.id === storeFree);
    assert.ok(freeStore.to_day > freeStore.from_day);

    await db.exec('reset role');
    // Desvinculados e adiados para o próximo envio. Adiar nunca movimenta:
    // quem estava sem movimento continua sem; quem já estava movimentado volta sem movimento.
    assert.equal(Number(await scalar('select count(*) from shipment_lots where lot_id=$1', [lotLinked])), 0);
    for (const lot of [lotLinked, lotFree]) {
      const row = (await db.query('select shipping_date::text d, moved_at from lots where id=$1', [lot])).rows[0];
      assert.equal(row.d, TO); assert.equal(row.moved_at, null);
    }
    for (const issue of [raffle, envelope, replacement]) {
      const row = (await db.query(
        'select shipping_date::text d, shipment_id, moved_at, moved_by from logistics_pending where id=$1', [issue])).rows[0];
      assert.equal(row.d, TO); assert.equal(row.shipment_id, null);
      assert.equal(row.moved_at, null); assert.equal(row.moved_by, null);
    }
    for (const order of [storeLinked, storeFree]) {
      const row = (await db.query(
        'select shipping_date::text d, shipment_id, boxed_at, handled_by, fulfillment_status from store_orders where id=$1', [order])).rows[0];
      assert.equal(row.d, order === storeLinked ? TO : freeStore.to_day);
      assert.equal(row.shipment_id, null);
      assert.equal(row.boxed_at, null); assert.equal(row.handled_by, null);
      assert.equal(row.fulfillment_status, 'awaiting');
    }
    // Vizinho não selecionado e etiquetas preservados (sem cancelamento).
    assert.equal(Number(await scalar(
      'select count(*) from shipment_lots where shipment_id=$1 and lot_id=$2', [ship1, lotNeighbor])), 1);
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotNeighbor]), FROM);
    assert.notEqual(await scalar('select moved_at from lots where id=$1', [lotNeighbor]), null);
    assert.deepEqual((await db.query('select code, status from shipments order by code')).rows, [
      { code: 'E1', status: 'released' }, { code: 'E2', status: 'pending' }, { code: 'E3', status: 'posted' },
    ]);
    // Snapshot sem os itens adiados, com o vizinho e o valor declarado original.
    const snapshot = await scalar('select content_snapshot from shipments where id=$1', [ship1]);
    assert.deepEqual(snapshot.lots.map(x => x.id), [lotNeighbor]);
    assert.deepEqual(snapshot.logistics, []);
    assert.deepEqual(snapshot.store, []);
    assert.equal(snapshot.declared_value, 45);
    // Auditoria completa.
    const audit = (await db.query(
      `select item_kind, customer_id, from_day::text f, to_day::text t, previous_shipment_code,
              reason, responsible_name, created_by
         from report_shipment_postponements order by item_kind, item_id`)).rows;
    assert.equal(audit.length, 7);
    assert.deepEqual(audit.map(a => a.item_kind).sort(),
      ['envelope', 'lot', 'lot', 'raffle', 'replacement', 'store', 'store']);
    assert.ok(audit.every(a => a.t > a.f
      && a.reason === 'Item não encontrado na embalagem'
      && a.responsible_name === 'Maria Estoque' && a.created_by));
    assert.equal(audit.filter(a => a.f === FROM && a.t === TO).length, 7);
    assert.equal(audit.filter(a => a.previous_shipment_code).length, 4);
    assert.equal(new Set(audit.map(a => a.customer_id)).size, 2);

    // Repetir a mesma solicitação não adia de novo nem duplica auditoria.
    await db.exec("set role authenticated");
    const repeated = (await postpone(
      [lotLinked, lotFree], [raffle, envelope, replacement], [storeLinked, storeFree],
      'Item não encontrado na embalagem', 'Maria Estoque', requestId,
    )).rows[0].result;
    assert.equal(repeated.postponed, 7);
    assert.equal(repeated.linked, 4);
    await db.exec('reset role');
    assert.equal(Number(await scalar('select count(*) from report_shipment_postponements')), 7);
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotLinked]), TO);

    // Adiar nunca antecipa: item com data posterior à etiqueta vai para
    // depois da própria data; snapshot malformado não derruba o adiamento.
    await db.query("update lots set shipping_date='2099-12-01' where id=$1", [lotNeighbor]);
    await db.query(`update shipments set content_snapshot=$2::jsonb where id=$1`,
      [ship1, JSON.stringify({ lots: [{ id: lotNeighbor }, { id: 'bad' }, { name: 'sem id' }], logistics: [], store: [], declared_value: 45 })]);
    await db.exec("set role authenticated");
    const anticipated = (await postpone([lotNeighbor], [], [],
      'Item não encontrado na embalagem', 'Maria Estoque', id())).rows[0].result;
    assert.equal(anticipated.items[0].from_day, '2099-12-01');
    assert.equal(anticipated.items[0].to_day, '2099-12-08');
    await db.exec('reset role');
    const snapshotAfter = await scalar('select content_snapshot from shipments where id=$1', [ship1]);
    assert.deepEqual(snapshotAfter.lots, [{ id: 'bad' }, { name: 'sem id' }]);

    // Loja adiada não entra em etiqueta anterior ao próximo envio.
    await db.exec('set role service_role');
    const expectedC2 = JSON.stringify({
      lots: [{ id: lotFree, value: 10 }],
      logistics: [{ id: envelope, value: 5 }, { id: replacement, value: 5 }],
      store: [{ id: storeFree, value: 20 }],
    });
    await assert.rejects(
      db.query("select validate_shipment_draft_before_envelopes($1,$2,$3::jsonb)", [c2, FROM, expectedC2]),
      /conteúdo do pacote mudou/);
    await db.query("select validate_shipment_draft_before_envelopes($1,$2,$3::jsonb)", [c2, TO, expectedC2]);
    await db.exec('reset role; set role anon');
    await assert.rejects(postpone([lotNeighbor], [], []), /permission denied/);
  } finally {
    await db.close();
  }
});
