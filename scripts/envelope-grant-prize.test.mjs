import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { envelopeGrantFixture as fixture } from './helpers/envelope-grant-fixture.mjs';
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];

test('concessão vincula PEN existente: para abrir visível, zero financeiro, sem duplicar', async () => {
  const db = await fixture();
  try {
    const grant = await one(db, `select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111','e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1',
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15',
      'Prêmio Top 1 leilão da noite 09/12/2026','dddddddd-dddd-dddd-dddd-dddddddddddd') id`);
    const state = await one(db, `
      select
        (select count(*)::int from public.logistics_pending where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') pens,
        (select shipping_date::text from public.logistics_pending where code='PEN-F3A01A0839') pen_date,
        (select shipping_declared_value::float from public.logistics_pending where code='PEN-F3A01A0839') pen_value,
        (select count(*)::int from public.envelope_units u join public.envelope_orders o on o.id=u.order_id
          where u.customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and u.opened_at is null and o.status='paid') para_abrir,
        (select count(*)::int from public.envelope_units where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and opened_at is not null) abertas,
        (select amount_cents from public.envelope_orders where id=$1) amount,
        (select freight_cents from public.envelope_orders where id=$1) freight,
        (select count(*)::int from public.envelope_orders where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and (kind='freight' or freight_cents>0)) freight_orders,
        (select count(*)::int from public.envelope_events where order_id=$1 and event='admin_grant') audit`,
      [grant.id]);
    assert.deepEqual(state, { pens: 1, pen_date: '2026-12-15', pen_value: 0,
      para_abrir: 2, abertas: 0, amount: 0, freight: 0, freight_orders: 0, audit: 1 });

    // Idempotente: mesma chave e nova chave para o mesmo PEN.
    for (const req of ['e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1',
                       'e2e2e2e2-e2e2-e2e2-e2e2-e2e2e2e2e2e2']) {
      const again = await one(db, `select public.grant_envelope_packs(
        '11111111-1111-1111-1111-111111111111',$1,
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15',
        'Prêmio Top 1 leilão da noite 09/12/2026','dddddddd-dddd-dddd-dddd-dddddddddddd') id`, [req]);
      assert.equal(again.id, grant.id);
    }
    assert.equal((await one(db, `select count(*)::int n from public.envelope_units
      where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'`)).n, 2);

    // Abrir os dois revela na coleção reutilizando o PEN, sem segundo item.
    const units = (await db.query(`select id from public.envelope_units
      where order_id=$1 order by sequence`, [grant.id])).rows;
    for (const [i, unit] of units.entries()) {
      await db.query(`select public.open_envelope_unit(
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',$1,$2,$3)`,
        [unit.id, 1000 + i, 2000 + i]);
    }
    const opened = await one(db, `
      select (select count(*)::int from public.logistics_pending
                where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') pens,
             (select count(*)::int from public.envelope_units u
                join public.envelope_orders o on o.id=u.order_id
                where u.order_id=$1 and u.opened_at is not null and u.player is not null
                  and u.logistics_id is null
                  and o.grant_logistics_id='dddddddd-dddd-dddd-dddd-dddddddddddd') colecao`,
      [grant.id]);
    assert.deepEqual(opened, { pens: 1, colecao: 2 });

    const stats = (await one(db, `select public.envelope_dashboard_window(
      now() - interval '1 day', now() + interval '1 day') s`)).s;
    assert.equal(stats.sold, 0); assert.equal(stats.orders, 0);
    assert.equal(stats.gross_cents, 0); assert.equal(stats.opened, 0);
    assert.deepEqual(stats.distribution, []);
  } finally { await db.close(); }
});

test('permissão, divergências e cliente inexistente são recusados sem criar nada', async () => {
  const db = await fixture();
  try {
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '22222222-2222-2222-2222-222222222222',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15','x',
      'dddddddd-dddd-dddd-dddd-dddddddddddd')`), /Acesso negado/);
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '99999999-9999-9999-9999-999999999999',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15','x',
      'dddddddd-dddd-dddd-dddd-dddddddddddd')`), /Acesso negado/);
    // Quantidade divergente do PEN e cliente sem cadastro (não cria cadastro).
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',1,'2026-12-15','x',
      'dddddddd-dddd-dddd-dddd-dddddddddddd')`), /Confira o item/);
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'ffffffff-ffff-ffff-ffff-ffffffffffff','desafiante',2,'2026-12-15','x',null)`),
      /Cliente não encontrado/);
    const privs = await one(db, `select
      has_function_privilege('anon','public.grant_envelope_packs(uuid,uuid,uuid,text,integer,date,text,uuid)','execute') anon,
      has_function_privilege('authenticated','public.grant_envelope_packs(uuid,uuid,uuid,text,integer,date,text,uuid)','execute') auth,
      has_function_privilege('service_role','public.grant_envelope_packs(uuid,uuid,uuid,text,integer,date,text,uuid)','execute') svc`);
    assert.deepEqual(privs, { anon: false, auth: false, svc: true });
    assert.equal((await one(db, 'select count(*)::int n from public.envelope_orders')).n, 0);
    assert.equal((await one(db, 'select count(*)::int n from public.customers')).n, 3);
  } finally { await db.close(); }
});

test('concessão nova cria PEN e pacotes juntos; prêmio não gera frete nem liquidação', async () => {
  const db = await fixture();
  try {
    const grant = await one(db, `select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','estrelas',2,'2026-12-15',
      'Prêmio Top 2 leilão da noite 09/12/2026',null) id`);
    const state = await one(db, `
      select (select count(*)::int from public.logistics_pending
                where customer_id='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
                  and source_kind='replacement' and quantity=2
                  and shipping_date='2026-12-15' and shipping_declared_value=0) pens,
             (select count(*)::int from public.envelope_units where order_id=$1 and opened_at is null) fechados`,
      [grant.id]);
    assert.deepEqual(state, { pens: 1, fechados: 2 });
    // Só prêmio fechado não habilita cobrança de frete dos pacotinhos.
    await assert.rejects(db.query(`select public.create_envelope_order(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',gen_random_uuid(),null,1,'freight')`),
      /Não há pacotinhos aguardando envio/);
    await assert.rejects(db.query(`select public.create_envelope_freight_order(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',gen_random_uuid(),'2026-12-15')`),
      /Não há pacotinhos aguardando envio nesta data/);
    const ref = (await one(db, 'select external_reference r from public.envelope_orders where id=$1', [grant.id])).r;
    assert.match(ref, /^grant_/);
    await assert.rejects(db.query(
      `select public.settle_envelope_payment($1,'mp-x',0,'refunded',now())`, [ref]),
      /Concessão gratuita não tem pagamento/);
  } finally { await db.close(); }
});

test('vizinho comprado: abrir cria PEN envelope com valor e conta no dashboard', async () => {
  const db = await fixture();
  try {
    const order = await one(db, `insert into public.envelope_orders(
        customer_id,request_key,kind,catalog_id,quantity,snapshot,amount_cents,
        fee_percent,status,shipping_date,paid_at)
      values('cccccccc-cccc-cccc-cccc-cccccccccccc',gen_random_uuid(),'pack','lendas',1,
        (select to_jsonb(c) from public.envelope_catalog c where c.id='lendas'),
        5990,1,'paid','2026-12-15',now()) returning id`);
    const unit = await one(db, `insert into public.envelope_units(order_id,customer_id,sequence)
      values($1,'cccccccc-cccc-cccc-cccc-cccccccccccc',1) returning id`, [order.id]);
    await db.query(`select public.open_envelope_unit(
      'cccccccc-cccc-cccc-cccc-cccccccccccc',$1,1000,2000)`, [unit.id]);
    const pen = await one(db, `select source_kind, shipping_declared_value::float v
      from public.logistics_pending
      where customer_id='cccccccc-cccc-cccc-cccc-cccccccccccc'`);
    assert.deepEqual(pen, { source_kind: 'envelope', v: 59.9 });
    const stats = (await one(db, `select public.envelope_dashboard_window(
      now() - interval '1 day', now() + interval '1 day') s`)).s;
    assert.equal(stats.sold, 1); assert.equal(stats.orders, 1);
    assert.equal(stats.gross_cents, 5990); assert.equal(stats.opened, 1);
  } finally { await db.close(); }
});

test('coleção/histórico: prêmio não vira compra nem card de frete', () => {
  const compile = path => ts.transpileModule(fs.readFileSync(path, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const ex = {};
  vm.runInNewContext(compile('src/lib/envelopes.ts'), { exports: ex });
  const grantUnit = { order: { code: 'PAC-X', status: 'paid', admin_grant_batch: 'b' },
    order_id: 'x', opened_at: '2026-12-10T12:00:00Z',
    logistics: { moved_at: null, shipment_id: null, shipping_date: '2026-12-15', cancelled_at: null } };
  assert.equal(ex.envelopeUnitOrigin(grantUnit), 'Pacote prêmio');
  assert.equal(ex.envelopeDelivery(grantUnit), 'A separar');
  const server = fs.readFileSync('src/lib/envelopes-server.ts', 'utf8');
  assert.ok(server.includes('.is("admin_grant_batch",null)'),
    'histórico de compras do cliente exclui concessão gratuita');
  assert.ok(server.includes('ready.some(unit => !unit.order?.admin_grant_batch)'),
    'pacote prêmio sozinho não dispara card de frete');
  const action = fs.readFileSync('src/app/actions/envelopes.ts', 'utf8');
  assert.ok(action.includes('grant_envelope_packs') && action.includes('profile.role === "viewer"'),
    'concessão pela equipe, viewer recusado');
});
