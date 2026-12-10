import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, deps = {}, extra = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, console, AbortSignal, Headers, Response, URL,
    process: { env: {} }, require: n => deps[n] ?? {}, ...extra,
  });
  return exports;
}

test('erro HTML (Cloudflare 521/525) é truncado no fetch central do Supabase', async () => {
  const html = '<!DOCTYPE html><html>' + 'x'.repeat(5000) + '</html>';
  const { supabaseTimeoutFetch, SUPABASE_ERROR_BODY_MAX_CHARS } = load(
    'src/lib/supabase/timeout-fetch.ts', {},
    { fetch: async () => new Response(html, { status: 521, headers: { 'content-type': 'text/html; charset=UTF-8' } }) },
  );
  const response = await supabaseTimeoutFetch('https://example.invalid/rest/v1/lots');
  assert.equal(response.status, 521);
  const body = await response.text();
  assert.ok(body.length <= SUPABASE_ERROR_BODY_MAX_CHARS + 20, `corpo com ${body.length} chars`);
  assert.match(body, /\[truncado\]$/);
});

test('resposta ok e erro JSON passam intactos pelo fetch central', async () => {
  const ok = new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const jsonError = new Response(JSON.stringify({ code: '57014', message: 'statement timeout' }),
    { status: 500, headers: { 'content-type': 'application/json' } });
  const replies = [ok, jsonError];
  const { supabaseTimeoutFetch } = load('src/lib/supabase/timeout-fetch.ts', {},
    { fetch: async () => replies.shift() });
  assert.equal(await supabaseTimeoutFetch('https://example.invalid/'), ok);
  assert.equal(await supabaseTimeoutFetch('https://example.invalid/'), jsonError);
});

test('dashboard: 57014/abort/timeout não repetem; rede transitória repete', () => {
  const { isTransientLotPageError } = load('src/lib/analytics.ts', {
    'server-only': {}, 'next/cache': { unstable_cache: fn => fn },
  });
  assert.equal(isTransientLotPageError({ code: '57014', message: 'canceling statement due to statement timeout' }), false);
  assert.equal(isTransientLotPageError({ message: 'AbortError: The operation was aborted' }), false);
  assert.equal(isTransientLotPageError({ message: 'request timeout' }), false);
  assert.equal(isTransientLotPageError({ code: '42501', message: 'permission denied' }), false);
  assert.equal(isTransientLotPageError({ message: 'TypeError: fetch failed' }), true);
  assert.equal(isTransientLotPageError({ message: 'read ECONNRESET' }), true);
  assert.equal(isTransientLotPageError({ message: '502 Bad Gateway' }), true);
});

test('SuperFrete: chamada sem timeoutMs ganha teto padrão (signal)', async () => {
  let signal;
  const sf = load('src/lib/superfrete.ts',
    { 'server-only': {}, '@/lib/lots': { siteUrl: () => 'https://example.invalid' } },
    {
      process: { env: { SUPERFRETE_TOKEN: 'fixture-only', SUPERFRETE_SANDBOX: 'false' } },
      fetch: async (_url, options) => { signal = options.signal; return { ok: true, json: async () => ({}) }; },
    });
  await sf.cancelOrder('order-1', 'teste');
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
});

test('envelopes usam cache(), página paraleliza e comércio público usa getClaims', () => {
  const access = fs.readFileSync('src/lib/envelope-access-server.ts', 'utf8');
  assert.match(access, /export const getEnvelopeAccess = cache\(/);
  assert.match(access, /export const canUseEnvelopeSimulation = cache\(/);
  const page = fs.readFileSync('src/app/(client)/painel/(app)/envelopes/page.tsx', 'utf8');
  assert.match(page, /Promise\.allSettled\(\[\s*getEnvelopeAccess\(customer\.id\),\s*canUseEnvelopeSimulation\(customer\.id\),?\s*\]\)/);
  const commerce = fs.readFileSync('src/lib/public-commerce-server.ts', 'utf8');
  assert.match(commerce, /getClaims\(\)/);
  assert.doesNotMatch(commerce, /getUser\(\)/);
});

test('cliente browser do Supabase é singleton com fetch com teto, sem desligar autoRefresh', () => {
  const client = fs.readFileSync('src/lib/supabase/client.ts', 'utf8');
  assert.match(client, /browserClient \?\?=/);
  assert.match(client, /global: \{ fetch: supabaseTimeoutFetch \}/);
  assert.doesNotMatch(client, /autoRefreshToken: false/);
});
