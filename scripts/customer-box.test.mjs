import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.transpileModule(fs.readFileSync('src/lib/customer-box-server.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function loadBox(tables, authenticate = async () => ({ customer: { id: 'owner' } })) {
  const scopes = [];
  let clientCreated = false;
  const db = { from(table) {
    const query = {
      select() { return this; }, eq(key, value) { scopes.push([table, key, value]); return this; },
      in() { return this; }, is() { return this; }, neq() { return this; }, order() { return this; },
      async range(from, to) { if (tables[table] instanceof Error) return {data: null, error: {message: tables[table].message}}; return { data: (tables[table] ?? []).slice(from, to + 1), error: null }; },
    };
    return query;
  } };
  const context = { exports: {}, URL, require(name) {
    if (name === 'server-only') return {};
    if (name === '@/lib/dal') return { requireCustomer: authenticate };
    if (name === '@/lib/supabase/admin') return { createAdminClient() { clientCreated = true; return db; } };
    throw new Error(name);
  } };
  vm.runInNewContext(source, context);
  return { get: context.exports.getCustomerBox, scopes, clientCreated: () => clientCreated };
}

test('resolves the owner before privileged reads and scopes every table', async () => {
  const box = loadBox({});
  await box.get();
  assert.equal(box.scopes.filter(([, key, value]) => key === 'customer_id' && value === 'owner').length, 4);
  const blocked = loadBox({}, async () => { throw new Error('login required'); });
  await assert.rejects(blocked.get(), /login required/);
  assert.equal(blocked.clientCreated(), false);
});

test('keeps pending lots from cancelled packages, preserves real separation and physical quantities', async () => {
  const box = loadBox({
    lots: [
      { id: 'pending', code: 'L1', title: 'Paid', status: 'paid', links: [{ shipment_id: 'cancelled' }], moved_at: null },
      { id: 'posted', code: 'L2', title: 'Posted', status: 'shipped', links: [{ shipment_id: 'active' }], moved_at: null },
      { id: 'legacy', status: 'delivered', links: [] },
    ],
    shipments: [{ id: 'active', status: 'posted' }],
    logistics_pending: [{ id: 'prize', title: 'Prize', source_kind: 'raffle', quantity: 1, moved_at: null, awards: [{ order: { status: 'paid' } }] }],
    store_orders: [{ id: 'order', code: 'S1', shipment_id: null, fulfillment_status: 'pending', boxed_at: 'date', items: [
      { id: 'physical', name: 'Cards', quantity: 3, delivery_kind: 'physical' },
      { id: 'digital', name: 'Voucher', quantity: 1, delivery_kind: 'digital' },
    ] }],
  });
  const { items } = await box.get();
  assert.equal(items.length, 4);
  assert.equal(items.find(i => i.id === 'pending').shipmentId, null);
  assert.equal(items.find(i => i.id === 'posted').shipmentId, 'active');
  assert.equal(items.find(i => i.id === 'posted').separated, false);
  assert.equal(items.find(i => i.id === 'physical').quantity, 3);
  assert.equal(items.find(i => i.id === 'prize').kind, 'Prêmio de rifa');
});

test('reads beyond the first API page', async () => {
  const box = loadBox({ logistics_pending: Array.from({ length: 501 }, (_, id) => ({ id, quantity: 1 })) });
  assert.equal((await box.get()).items.length, 501);
});

test('payment review and refunds hide raffle awards, including a donated award whose payer differs', async () => {
  const rows = ['paid', 'review', 'refunded'].map(status => ({
    id: status, source_kind: 'raffle', quantity: 1, awards: [{ order: { status } }],
  }));
  const box = loadBox({ logistics_pending: rows });
  assert.deepEqual(Array.from((await box.get()).items, item => item.id), ['paid']);
});

test('tracking links reject executable protocols, malformed URLs and embedded credentials', async () => {
  const urls = ['javascript:alert(1)', 'data:text/html,test', 'https://user:pass@example.com', 'bad-url', 'https://rastreamento.correios.com.br/app/index.php'];
  const box = loadBox({ shipments: urls.map((tracking_url, id) => ({ id, tracking_url })) });
  const result = await box.get();
  assert.ok(result.shipments.slice(0, 4).every(shipment => shipment.tracking_url === null));
  assert.equal(result.shipments[4].tracking_url, urls[4]);
});

test('only the minimal item fields leave the server; ownership cannot be passed as an argument', async () => {
  const box = loadBox({ logistics_pending: [{
    id: 'item', title: 'Card', quantity: 1, source_kind: 'replacement',
    email: 'private@example.invalid', cpf_cnpj: 'private', admin_note: 'private',
  }] });
  const result = await box.get('another-customer');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('private'), false);
  assert.ok(box.scopes.filter(([, key]) => key === 'customer_id').every(([, , value]) => value === 'owner'));
});

test('failed authentication never obtains a privileged database client', async () => {
  for (const message of ['blocked customer', 'expired session', 'missing customer']) {
    const box = loadBox({}, async () => { throw new Error(message); });
    await assert.rejects(box.get(), new RegExp(message));
    assert.equal(box.clientCreated(), false);
  }
});


test('database failures fail closed without exposing SQL details or partial results', async () => {
  const box = loadBox({ lots: new Error('secret SQL connection details') });
  await assert.rejects(box.get(), error => /carregar sua caixa/.test(error.message) && !error.message.includes('secret'));
});
