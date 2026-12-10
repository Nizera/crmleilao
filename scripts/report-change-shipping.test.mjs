import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Terças de envio futuras: antecipar 24/11 -> 17/11, adiar 17/11 -> 24/11.
const PREV = '2099-11-10';
const FROM = '2099-11-17';
const TO = '2099-11-24';

test('alterar envio: antecipa e adia com proteções, auditoria e frete', async () => {
  const db = new PGlite();
  const id = () => crypto.randomUUID();
  const c1 = id(), c2 = id();
  const ship1 = id(), shipPosted = id();
  const lotLinked = id(), lotFree = id(), lotNeighbor = id(), lotPosted = id();
  const envelope = id(), store = id(), envOrder = id();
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
      create table app_settings(id boolean primary key, shipping_weekday int);
      insert into app_settings values (true, 2);
      create table customers(id uuid primary key);
      create table shipments(id uuid primary key, code text, customer_id uuid, batch_date date,
        status text, content_snapshot jsonb, created_at timestamptz default now());
      create table lots(id uuid primary key, code text, customer_id uuid, status text,
        shipping_date date, auction_date date, shipped_at timestamptz, moved_at timestamptz);
      create table shipment_lots(shipment_id uuid, lot_id uuid, primary key (shipment_id, lot_id));
      create table logistics_pending(id uuid primary key, code text, customer_id uuid, source_kind text,
        shipping_date date, shipment_id uuid, cancelled_at timestamptz, moved_at timestamptz, moved_by uuid);
      create table store_orders(id uuid primary key, code text, customer_id uuid, payment_status text,
        fulfillment_status text, shipment_id uuid, boxed_at timestamptz, handled_by uuid,
        shipping_date date, created_at timestamptz default now(), updated_at timestamptz default now());
      create table store_order_items(id uuid primary key, order_id uuid, delivery_kind text);
      create table envelope_orders(id uuid primary key, customer_id uuid, shipping_date date, status text);
      create table envelope_units(id uuid primary key, logistics_id uuid, order_id uuid, customer_id uuid);
      create table shipment_freight_obligations(id uuid primary key default gen_random_uuid(),
        customer_id uuid, shipping_date date, status text, origin_modality text,
        updated_at timestamptz default now(), created_at timestamptz default now());
      create table report_shipment_postponements(
        id bigint generated always as identity primary key, batch_id uuid not null,
        item_kind text not null, item_id uuid not null, customer_id uuid not null,
        from_day date not null, to_day date not null, previous_shipment_id uuid,
        previous_shipment_code text, previous_shipment_status text,
        reason text not null, responsible_name text not null, created_by uuid,
        created_at timestamptz not null default now());
      grant usage on schema public, auth to authenticated;
    `);
    const migration = await readFile(
      'supabase/migrations/20261209223000_alterar_envio_antecipar.sql', 'utf8');
    await db.exec(migration);
    const retest = await readFile(
      'supabase/migrations/20261209234500_alterar_envio_reteste.sql', 'utf8');
    await db.exec(retest);
    await db.exec(retest); // idempotente

    await db.query('insert into customers values ($1), ($2)', [c1, c2]);
    await db.query(
      `insert into shipments(id, code, customer_id, batch_date, status, content_snapshot)
       values ($1,'E1',$3,$4::date,'released',$5::jsonb), ($2,'E3',$3,$4::date,'posted',null)`,
      [ship1, shipPosted, c1, TO, JSON.stringify({
        lots: [{ id: lotLinked }, { id: lotNeighbor }], logistics: [], store: [] })]);
    for (const [lot, customer, code, moved] of [
      [lotLinked, c1, 'L-VINC', true], [lotFree, c2, 'L-LIVRE', false],
      [lotNeighbor, c1, 'L-VIZINHO', true], [lotPosted, c1, 'L-POSTADO', true],
    ]) {
      await db.query(
        `insert into lots(id, code, customer_id, status, shipping_date, auction_date, moved_at)
         values ($1,$2,$3,'paid',$4::date,'2099-11-09',case when $5 then now() end)`,
        [lot, code, customer, TO, moved]);
    }
    await db.query('insert into shipment_lots values ($1,$2), ($1,$3), ($4,$5)',
      [ship1, lotLinked, lotNeighbor, shipPosted, lotPosted]);
    await db.query(
      `insert into logistics_pending(id, code, customer_id, source_kind, shipping_date, moved_at, moved_by)
       values ($1,'PAC-1',$2,'envelope',$3::date,now(),$2)`, [envelope, c2, TO]);
    await db.query('insert into envelope_orders values ($1,$2,$3::date,$4)', [envOrder, c2, TO, 'paid']);
    await db.query('insert into envelope_units values ($1,$2,$3,$4)', [id(), envelope, envOrder, c2]);
    await db.query(
      `insert into store_orders(id, code, customer_id, payment_status, fulfillment_status, shipping_date, boxed_at, handled_by)
       values ($1,'LJ-1',$2,'paid','processing',$3::date,now(),$2)`, [store, c2, TO]);
    await db.query('insert into store_order_items values ($1,$2,$3)', [id(), store, 'physical']);
    // Frete pago na origem (c2) e devido no destino: acompanha sem cobrar de novo.
    await db.query(
      `insert into shipment_freight_obligations(customer_id, shipping_date, status, origin_modality)
       values ($1,$2::date,'paid','auction'), ($1,$3::date,'due','raffle')`, [c2, TO, FROM]);

    const change = (lots, issues, storeIds, direction, target, requestId = null) =>
      db.query(
        'select change_report_items_shipping($1::uuid[],$2::uuid[],$3::uuid[],$4,$5,$6::uuid,$7,$8::date) result',
        [lots, issues, storeIds, 'Cliente pediu para juntar no envio', 'Daniel', requestId, direction, target]);

    await db.exec("set role authenticated; select set_config('test.staff','true',false)");
    // Direção/data inválidas e item postado: recusa atômica.
    await assert.rejects(change([lotFree], [], [], 'sideways', FROM), /adiar ou antecipar/);
    await assert.rejects(change([lotFree], [], [], 'anticipate', '2099-11-18'), /data de envio válida/);
    await assert.rejects(change([lotFree], [], [], 'anticipate', TO), /não antecipa/);
    await assert.rejects(change([lotFree], [], [], 'postpone', FROM), /não adia/);
    await assert.rejects(change([lotFree, lotPosted], [], [], 'anticipate', FROM), /já foi postado/);
    await db.exec('reset role');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotFree]), TO);
    assert.equal(Number(await scalar('select count(*) from report_shipment_postponements')), 0);
    await db.exec('set role authenticated');

    // Antecipa multi-cliente/multi-tipo para a terça anterior.
    const requestId = id();
    const result = (await change(
      [lotLinked, lotFree], [envelope], [store], 'anticipate', FROM, requestId)).rows[0].result;
    assert.equal(result.changed, 4);
    assert.equal(result.direction, 'anticipate');
    assert.equal(result.linked, 1);
    assert.ok(result.items.every(item => item.from_day === TO && item.to_day === FROM));

    await db.exec('reset role');
    for (const lot of [lotLinked, lotFree]) {
      const row = (await db.query('select shipping_date::text d, moved_at from lots where id=$1', [lot])).rows[0];
      assert.equal(row.d, FROM); assert.equal(row.moved_at, null); // nunca movimenta
    }
    assert.equal(Number(await scalar('select count(*) from shipment_lots where lot_id=$1', [lotLinked])), 0);
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotNeighbor]), TO);
    assert.notEqual(await scalar('select moved_at from lots where id=$1', [lotNeighbor]), null);
    assert.equal(await scalar('select status from shipments where id=$1', [ship1]), 'released');
    const snapshot = await scalar('select content_snapshot from shipments where id=$1', [ship1]);
    assert.deepEqual(snapshot.lots.map(x => x.id), [lotNeighbor]);
    const issue = (await db.query(
      'select shipping_date::text d, moved_at from logistics_pending where id=$1', [envelope])).rows[0];
    assert.equal(issue.d, FROM); assert.equal(issue.moved_at, null);
    assert.equal(await scalar('select shipping_date::text from envelope_orders where id=$1', [envOrder]), FROM);
    const order = (await db.query(
      'select shipping_date::text d, boxed_at, fulfillment_status from store_orders where id=$1', [store])).rows[0];
    assert.equal(order.d, FROM); assert.equal(order.boxed_at, null);
    assert.equal(order.fulfillment_status, 'awaiting');
    // Frete: pago acompanha para FROM, devido do destino cancelado, nada em TO.
    assert.deepEqual((await db.query(
      `select shipping_date::text d, status from shipment_freight_obligations
        where customer_id=$1 order by status`, [c2])).rows,
      [{ d: FROM, status: 'cancelled' }, { d: FROM, status: 'paid' }]);
    const audit = (await db.query(
      'select direction, from_day::text f, to_day::text t from report_shipment_postponements')).rows;
    assert.equal(audit.length, 4);
    assert.ok(audit.every(a => a.direction === 'anticipate' && a.f === TO && a.t === FROM));

    // Idempotência e reuso da solicitação com outra direção.
    await db.exec('set role authenticated');
    const repeated = (await change(
      [lotLinked, lotFree], [envelope], [store], 'anticipate', FROM, requestId)).rows[0].result;
    assert.equal(repeated.changed, 4);
    await assert.rejects(change(
      [lotLinked, lotFree], [envelope], [store], 'postpone', TO, requestId), /já foi utilizada/);
    await db.exec('reset role');
    assert.equal(Number(await scalar('select count(*) from report_shipment_postponements')), 4);

    // Adia de volta pelo caminho novo e pelo antigo (compatibilidade).
    await db.exec('set role authenticated');
    const back = (await change([lotFree], [], [], 'postpone', TO, id())).rows[0].result;
    assert.equal(back.direction, 'postpone');
    const legacy = (await db.query(
      'select postpone_report_items($1::uuid[],$2::uuid[],$3::uuid[],$4,$5,$6::uuid) result',
      [[lotLinked], [], [], 'Item não encontrado', 'Maria', id()])).rows[0].result;
    assert.equal(legacy.postponed, 1);
    await db.exec('reset role');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotFree]), TO);
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotLinked]), TO);
    assert.deepEqual((await db.query(
      'select direction, count(*)::int n from report_shipment_postponements group by 1 order by 1')).rows,
      [{ direction: 'anticipate', n: 4 }, { direction: 'postpone', n: 2 }]);

    // Antecipar para envio passado encerrado (sem etiqueta aberta) é recusado.
    await db.query("update lots set shipping_date='2020-01-14' where id=$1", [lotFree]);
    await db.exec('set role authenticated');
    await assert.rejects(change([lotFree], [], [], 'anticipate', '2020-01-07'), /encerrado/);
    // Reteste dos erros históricos: staff=false, duplicata, cancelado,
    // adiar para o passado, auditoria completa.
    await db.exec("set role authenticated; select set_config('test.staff','false',false)");
    await assert.rejects(change([lotFree], [], [], 'postpone', TO), /Acesso negado/);
    await db.exec("select set_config('test.staff','true',false)");
    await assert.rejects(change([lotFree, lotFree], [], [], 'postpone', TO), /1 a 100 itens diferentes/);
    await assert.rejects(change([lotFree], [], [], 'postpone', '2020-01-14'), /data de envio futura/);
    const cancelled = id();
    await db.exec('reset role');
    await db.query(
      `insert into logistics_pending(id, code, customer_id, source_kind, shipping_date, cancelled_at)
       values ($1,'PEN-CANC',$2,'raffle',$3::date,now())`, [cancelled, c1, TO]);
    await db.exec('set role authenticated');
    await assert.rejects(change([], [cancelled], [], 'postpone', '2099-12-01'), /não pode ter o envio alterado/);
    await db.exec('reset role');
    const auditFull = (await db.query(
      `select reason, responsible_name, created_by from report_shipment_postponements
        where direction='anticipate' limit 1`)).rows[0];
    assert.equal(auditFull.reason, 'Cliente pediu para juntar no envio');
    assert.equal(auditFull.responsible_name, 'Daniel');
    assert.ok(auditFull.created_by);

    // Snapshot malformado não trava; frete reserved acompanha; pacotinho de
    // outro dono é recusado sem alterar nada.
    await db.exec('reset role');
    const shipBad = id(), lotBad = id(), lotReserved = id(), envOther = id(), envOrderOther = id(), c3 = id();
    await db.query(
      `insert into shipments(id, code, customer_id, batch_date, status, content_snapshot)
       values ($1,'E-BAD',$2,$3::date,'released','{"lots":"quebrado"}'::jsonb)`, [shipBad, c1, TO]);
    await db.query('insert into customers values ($1)', [c3]);
    await db.query(
      `insert into lots(id, code, customer_id, status, shipping_date, auction_date, moved_at)
       values ($1,'L-BAD',$2,'paid',$3::date,'2099-11-09',now()),
              ($4,'L-RES',$5,'paid',$3::date,'2099-11-09',null)`, [lotBad, c1, TO, lotReserved, c3]);
    await db.query('insert into shipment_lots values ($1,$2)', [shipBad, lotBad]);
    await db.query(
      `insert into shipment_freight_obligations(customer_id, shipping_date, status, origin_modality)
       values ($1,$2::date,'reserved','auction')`, [c3, TO]);
    await db.query(
      `insert into logistics_pending(id, code, customer_id, source_kind, shipping_date)
       values ($1,'PAC-OUTRO',$2,'envelope',$3::date)`, [envOther, c1, TO]);
    await db.query('insert into envelope_orders values ($1,$2,$3::date,$4)', [envOrderOther, c2, TO, 'paid']);
    await db.query('insert into envelope_units values ($1,$2,$3,$4)', [id(), envOther, envOrderOther, c2]);
    await db.exec('set role authenticated');
    await assert.rejects(change([], [envOther], [], 'postpone', '2099-12-01'), /outro cliente/);
    const badResult = (await change([lotBad, lotReserved], [], [], 'anticipate', FROM, id())).rows[0].result;
    assert.equal(badResult.changed, 2);
    await db.exec('reset role');
    assert.equal(await scalar('select status from shipments where id=$1', [shipBad]), 'released');
    assert.equal(await scalar('select shipping_date::text from lots where id=$1', [lotBad]), FROM);
    assert.equal(await scalar('select moved_at from lots where id=$1', [lotBad]), null);
    assert.equal(await scalar(
      `select shipping_date::text from shipment_freight_obligations
        where customer_id=$1 and status='reserved'`, [c3]), FROM);
    await db.exec('set role authenticated');
    await db.exec('reset role; set role anon');
    await assert.rejects(change([lotFree], [], [], 'postpone', TO), /permission denied/);
    void PREV;
  } finally {
    await db.close();
  }
});
