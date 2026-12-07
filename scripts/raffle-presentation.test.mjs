import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source = ts.transpileModule(fs.readFileSync('src/lib/raffle-presentation.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { summarizeRaffleCampaigns, raffleAwardStage, raffleNetRevenue } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
test('indicadores não confundem cancelamento, reserva e pagamento confirmado', () => {
  const order = { campaign_id: 'campaign', amount: 19.99, numbers: [0, 1], created_at: '2026-11-01', paid_at: null };
  const stats = summarizeRaffleCampaigns([{ ...order, status: 'paid' }, { ...order, status: 'pending' }, { ...order, status: 'cancelled' }, { ...order, status: 'expired' }, { ...order, status: 'review', numbers: [2] }, { ...order, campaign_id: 'other', status: 'paid', amount: 0.1, numbers: [3] }, { ...order, campaign_id: 'other', status: 'paid', amount: 0.2, numbers: [4] }], [{ campaign_id: 'campaign', kind: 'instant' }, { campaign_id: 'campaign', kind: 'main' }]);
  assert.deepEqual(stats.campaign, { paid: 2, reserved: 3, received: 19.99, instantPrizes: 1 });
  assert.equal(stats.other.received, 0.3);
});
test('prêmio em análise ou etiqueta cancelada não aparecem como entrega concluída', () => {
  assert.equal(raffleAwardStage({ order_status: 'review', shipment_status: 'delivered' }).index, -1);
  assert.equal(raffleAwardStage({ cancelled_at: '2026-11-01', order_status: 'paid' }).index, -1);
  assert.equal(raffleAwardStage({ order_status: 'paid', moved_at: '2026-11-01', shipment_id: 'old', shipment_status: 'cancelled' }).index, 1);
  assert.equal(raffleAwardStage({ order_status: 'paid' }).index, 0);
  assert.equal(raffleAwardStage({ order_status: 'paid', shipment_id: 'new', shipment_status: 'pending' }).index, 2);
  assert.equal(raffleAwardStage({ order_status: 'paid', shipment_id: 'new', shipment_status: 'delivered' }).index, 3);
});

test('líquido da rifa desconta 1% do bruto confirmado, com centavos consistentes', () => {
  for (const [gross, fee, net] of [[0,0,0],[1000,10,990],[1399.30,13.99,1385.31],[19.99,0.20,19.79],[0.50,0.01,0.49],[0.49,0,0.49]]) {
    const value=raffleNetRevenue(gross);
    assert.deepEqual(value,{gross,fee,net});
    assert.equal(Math.round(value.gross*100),Math.round(value.fee*100)+Math.round(value.net*100));
  }
  const stats=summarizeRaffleCampaigns([{campaign_id:'c',status:'paid',amount:100,numbers:[0],created_at:'2026-11-07',paid_at:'2026-11-07'},{campaign_id:'c',status:'pending',amount:500,numbers:[1],created_at:'2026-11-07',paid_at:null},{campaign_id:'c',status:'cancelled',amount:100,numbers:[2],created_at:'2026-11-07',paid_at:null}]);
  assert.equal(raffleNetRevenue(stats.c.received).net,99);
});
test('listagens usam resumo agregado com cache, sem varrer pedidos a cada abertura', () => {
  const server = fs.readFileSync('src/lib/raffle-presentation-server.ts', 'utf8');
  assert.match(server, /rpc\("raffle_campaign_summaries"/);
  assert.match(server, /unstable_cache\(loadRaffleSummaries/);
  assert.match(server, /revalidate: 60/);
  const migration = fs.readFileSync('supabase/migrations/20261207193000_raffle_campaign_summaries.sql', 'utf8');
  assert.match(migration, /sum\(cardinality\(o\.numbers\)\)/);
  assert.match(migration, /grant execute on function public\.raffle_campaign_summaries\(uuid\[\]\) to service_role/);
  for (const page of ['src/app/(admin)/admin/rifa/page.tsx', 'src/app/(client)/painel/(app)/rifas/page.tsx']) {
    const source = fs.readFileSync(page, 'utf8');
    assert.match(source, /readRaffleSummaries/);
    assert.doesNotMatch(source, /readRafflePresentation/);
    assert.match(source, /<Suspense/);
  }
});
test('login devolve destino sem renderizar dashboard/painel na action', () => {
  const auth = fs.readFileSync('src/app/actions/auth.ts', 'utf8');
  assert.match(auth, /return \{ redirectTo: "\/admin" \}/);
  assert.doesNotMatch(auth, /redirect\("\/admin"\)/);
  assert.doesNotMatch(auth, /redirect\(nextPath\)/);
});
test('emissão não força recálculo imediato do dashboard', () => {
  const shipments = fs.readFileSync('src/app/actions/shipments.ts', 'utf8');
  assert.match(shipments, /revalidateTag\("dashboard", "max"\)/);
  assert.doesNotMatch(shipments, /updateTag\("dashboard"\)/);
});
