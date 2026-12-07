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
