import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');

test('polling do admin nao faz refresh completo em intervalos curtos', () => {
  assert.match(read('src/components/admin/charges/charges-view.tsx'), /setInterval\(refresh,60_000\)/);
  assert.match(read('src/components/admin/reports/separation-report-view.tsx'), /setInterval\(refresh, 120_000\)/);
});

test('relatorio de um dia nao le todo o historico de pedidos da loja', () => {
  const source = read('src/lib/reports-server.ts');
  assert.match(source, /loadReportStoreOrders\(shippingDate\)/);
  assert.match(source, /shipment\.batch_date",shippingDate/);
  assert.match(source, /gte\("created_at"/);
});

test('pacotinhos carrega stats/catalogo so na aba que usa e sem select estrela', () => {
  const source = read('src/components/admin/envelope-admin-page.tsx');
  assert.match(source, /tab === "resumo" \? db\.rpc\("envelope_dashboard_window"/);
  assert.match(source, /tab === "configuracao" \? db\.from\("envelope_catalog"\)/);
  assert.doesNotMatch(source, /select\("\*|envelope_orders\(\*\)/);
});

test('envios busca paginas de etiquetas em paralelo', () => {
  assert.match(read('src/app/(admin)/admin/envios/page.tsx'), /labelPages[\s\S]*Promise\.all/);
});

test('envios limita concorrencia e filtra item fisico da loja no SQL sem corte de data', () => {
  const source = read('src/lib/shipments-server.ts');
  assert.match(source, /store_order_items!inner\(delivery_kind\)/);
  assert.match(source, /eq\('items\.delivery_kind','physical'\)/);
  assert.doesNotMatch(source, /storeQuery[\s\S]{0,400}gte\('created_at'/);
  assert.match(source, /mapWithConcurrency\(chunk\(customerIds, 100\), 2/);
  assert.match(source, /mapWithConcurrency\(chunk\(lotIds, 200\), 4/);
});

test('etiquetas nao repetem count exact nem attach por pagina', () => {
  const page = read('src/app/(admin)/admin/envios/page.tsx');
  assert.match(page, /withCount:false, attach:false/);
  assert.match(page, /rows: await attachLots\(labelRows\)/);
  assert.match(read('src/lib/dal.ts'), /params\.withCount === false/);
});

test('embalagem padrao da etiqueta e 10x8x13 com 0,3 kg', () => {
  const source = read('src/lib/shipments.ts');
  assert.match(source, /return \{ height: 10, width: 8, length: 13, weight: 0\.3 \}/);
  assert.match(read('src/components/admin/shipments/shipment-form-sheet.tsx'), /useState<Volume>\(defaultShipmentVolume\(\)\)/);
});
