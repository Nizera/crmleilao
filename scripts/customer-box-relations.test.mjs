import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the real loader with a query double; no production credentials or records.
const source = readFileSync(new URL('../src/lib/customer-box-server.ts', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture(awards, overrides = {}) {
  const tables = {
    lots: [], store_orders: [], shipments: [],
    logistics_pending: [{ id: 'prize', code: 'PRIZE', title: 'Prize', quantity: 1,
      source_kind: 'raffle', shipping_date: null, moved_at: null, shipment_id: null, awards }],
    ...overrides,
  };
  const calls = [];
  const db = { from(table) {
    const call = { table, filters: [], start: 0, end: 499 }; calls.push(call);
    const query = {
      select() { return query; }, order() { return query; }, in() { return query; },
      is() { return query; }, neq() { return query; },
      eq(key, value) { call.filters.push([key, value]); return query; },
      range(start, end) { call.start = start; call.end = end; return query; },
      then(resolve, reject) {
        return Promise.resolve({ data: tables[table].slice(call.start, call.end + 1), error: null })
          .then(resolve, reject);
      },
    };
    return query;
  } };
  return { db, calls };
}
function loader(db) {
  const testModule = { exports: {} };
  vm.runInNewContext(compiled, { module: testModule, exports: testModule.exports, URL,
    requireCustomer: async () => ({ customer: { id: 'fixture-customer' } }),
    createAdminClient: () => db,
  });
  return testModule.exports.getCustomerBox;
}

for (const [name, awards, count] of [
  ['unique paid award', { order: { status: 'paid' } }, 1],
  ['array of paid awards', [{ order: { status: 'paid' } }], 1],
  ['null award', null, 0], ['empty awards', [], 0],
  ['unpaid award', { order: { status: 'pending' } }, 0],
  ['refunded award', { order: { status: 'refunded' } }, 0],
  ['missing order', { order: null }, 0],
  ['legacy nested order array', { order: [{ status: 'paid' }] }, 1],
]) test(`customer box: ${name}`, async () => {
  const { db, calls } = fixture(awards);
  const result = await loader(db)();
  assert.equal(result.items.length, count);
  assert(calls.every(c => c.filters.some(([key, value]) => key === 'customer_id' && value === 'fixture-customer')));
});

test('customer box reads past the first 500 rows', async () => {
  const { db } = fixture(null, { logistics_pending: [], lots: Array.from({ length: 501 }, (_, i) => ({
    id: String(i), code: String(i), title: 'Lot', status: 'paid', links: [], shipping_date: null, moved_at: null,
  })) });
  assert.equal((await loader(db)()).items.length, 501);
});

test('customer box surfaces query errors instead of returning an empty box', async () => {
  const db = { from() {
    const query = new Proxy({}, { get: (_, key) => key === 'then'
      ? resolve => Promise.resolve({ data: null, error: { message: 'internal' } }).then(resolve)
      : () => query });
    return query;
  } };
  await assert.rejects(loader(db)(), /Não foi possível carregar sua caixa/);
});
