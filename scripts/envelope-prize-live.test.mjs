import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';

// Prêmio de sorteio da live: figurinha na coleção sem pedido (order_id
// null), logística replacement. Não pode contar no dashboard de
// pacotinhos nem ser tratada como pagamento pendente na coleção.
test('dashboard ignora prêmio sem pedido em opened/distribution', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.envelope_orders(
        id uuid primary key default gen_random_uuid(), kind text, quantity int,
        amount_cents int, fee_cents int default 0, refunded_cents int default 0,
        freight_cents int default 0, status text, created_at timestamptz, paid_at timestamptz);
      create table public.envelope_units(
        id uuid primary key default gen_random_uuid(), order_id uuid,
        rarity text, opened_at timestamptz);
      insert into public.envelope_orders(kind,quantity,amount_cents,status,created_at,paid_at)
        values('pack',1,5990,'paid','2026-12-08T12:00:00Z','2026-12-08T12:01:00Z')
        returning id;
    `);
    const order = (await db.query('select id from public.envelope_orders')).rows[0].id;
    await db.query(
      `insert into public.envelope_units(order_id,rarity,opened_at) values
       ($1,'Bronze','2026-12-08T12:02:00Z'),
       (null,'Bronze','2026-12-08T23:40:00Z'),
       (null,'Dourada','2026-12-08T23:41:00Z')`, [order]);
    await db.exec(fs.readFileSync(
      'supabase/migrations/20261208235000_premio_sorteio_live_dashboard.sql', 'utf8'));
    const stats = (await db.query(
      `select public.envelope_dashboard_window(
        '2026-12-08T03:00:00Z','2026-12-09T03:00:00Z') stats`)).rows[0].stats;
    assert.equal(stats.opened, 1, 'só a abertura comprada conta');
    assert.deepEqual(stats.distribution, [{ rarity: 'Bronze', quantity: 1 }]);
    assert.equal(stats.gross_cents, 5990);
    assert.equal(stats.sold, 1);
  } finally {
    await db.close();
  }
});

test('prêmio sem pedido continua na logística e fica fora da coleção', async () => {
  const compile = path => ts.transpileModule(fs.readFileSync(path, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const ex = {};
  vm.runInNewContext(compile('src/lib/envelopes.ts'), { exports: ex });
  const prize = { order: null, order_id: null, opened_at: '2026-12-08T23:40:00Z',
    logistics: { moved_at: null, shipment_id: null, shipping_date: '2026-12-15', cancelled_at: null } };
  assert.equal(ex.envelopeDelivery(prize), 'A separar');
  assert.equal(ex.envelopeUnitOrigin(prize), 'Prêmio sorteio live');
  const unpaid = { ...prize, order: { status: 'pending' }, order_id: 'x' };
  assert.equal(ex.envelopeDelivery(unpaid), 'Pagamento em análise ou estornado');
  const server = {};
  const collections = {};
  vm.runInNewContext(compile('src/lib/envelope-collections.ts'),{exports:collections});
  const q={
    select(fields){
      assert.ok(fields.includes('envelope_orders!inner'),'a coleção exige pedido');
      return this;
    },
    eq(){return this},is(){return this},gt(){return this},not(){return this},order(){return this},
    range(){return {data:[],count:0}}
  };
  vm.runInNewContext(compile('src/lib/envelopes-server.ts'),{exports:server,require:name=>
    name==='@/lib/supabase/admin'?{createAdminClient:()=>({from:()=>q})}:name==='@/lib/envelope-collections'?collections:{}});
  assert.equal(collections.isPurchasedPack(prize),false);
  const page=await server.loadEnvelopeCollectionPage('customer',0);
  assert.equal(page.total,0);
  await assert.rejects(()=>server.loadEnvelopeCollectionPage('customer',0,'','live'),/Coleção inválida/);
});
