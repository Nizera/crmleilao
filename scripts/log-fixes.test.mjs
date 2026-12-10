import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('ranking da rifa usa cache curto e mantém fallback null', async () => {
  const source = await read('src/lib/raffle-ranking-server.ts');
  assert.match(source, /unstable_cache/);
  assert.match(source, /revalidate: 30/);
  assert.match(source, /return null/);
});

test('frete do painel tenta de novo, loga o erro real e não derruba a página', async () => {
  const source = await read('src/lib/dal.ts');
  assert.match(source, /falha ao carregar o frete do período', result\.error\?\.code, result\.error\?\.message/);
  assert.match(source, /status: 'none', amount: 20/);
  assert.doesNotMatch(source, /throw new Error\('Não foi possível carregar o frete do período\.'\)/);
});

test('email-access registra o motivo da falha de vínculo', async () => {
  const source = await read('src/app/actions/customer-email.ts');
  assert.match(source, /profile not linked",linkError\.code,linkError\.message/);
  assert.match(source, /EMAIL_OTP_REQUIRED/);
});

test('fotos dos prêmios e lotes do dashboard têm retry com fallback', async () => {
  const photos = await read('src/lib/raffle-prize-images-server.ts');
  assert.match(photos, /falha ao carregar fotos dos prêmios/);
  assert.doesNotMatch(photos, /throw new Error\("Não foi possível carregar as fotos/);
  const analytics = await read('src/lib/analytics.ts');
  // Retry só p/ rede transitória (1x, com jitter); 57014/abort/timeout não repetem.
  assert.match(analytics, /isTransientLotPageError\(result\.error\)/);
  assert.match(analytics, /57014\|statement timeout\|abort/);
});

test('migration cria índices de cobertura do ranking e do frete', async () => {
  const sql = await read('supabase/migrations/20261209150000_indices_ranking_frete.sql');
  for (const name of [
    'raffle_orders_ranking_idx',
    'charges_customer_freight_idx',
    'lots_charge_shipping_idx',
    'envelope_orders_customer_freight_idx',
  ]) assert.match(sql, new RegExp(`create index if not exists ${name}`));
});
