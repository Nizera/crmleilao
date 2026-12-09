import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Regressao 09/12/2026: get_store_freight_quote era STABLE (migration 0041),
// mas desde o frete unificado a cotacao sincroniza obrigacoes com escrita.
// Wrapper STABLE roda em transacao read-only no PostgREST e falha com 25006,
// travando o carrinho da loja em "Confira o frete" sem gerar Pix.
test('cotacao de frete da loja e volatil e erro nao expoe migration ao cliente',async()=>{
  const migration=await readFile(new URL('../supabase/migrations/20261209184500_loja_frete_quote_volatil.sql',import.meta.url),'utf8');
  assert.match(migration,/alter function public\.get_store_freight_quote\(\) volatile/i);
  const action=await readFile(new URL('../src/app/actions/store.ts',import.meta.url),'utf8');
  assert.doesNotMatch(action,/migration 00\d\d/);
  assert.match(action,/Não foi possível conferir o frete agora/);
});
