import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
async function load(file) {
  const source = (await readFile(file, 'utf8')).replace('"zod"', JSON.stringify(pathToFileURL(require.resolve('zod')).href));
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}
test('lote aceita foto de Variedades (agent e legada uuid) e catalogoIds', async () => {
  const { programLotSchema } = await load('src/lib/auction-programming.ts');
  const lot = { id: '11111111-1111-4111-8111-111111111111', title: 'ÁLBUM DOURADO + 10 PACOTES', startCents: 3500, incrementCents: 1000, buyNowCents: null };
  assert.equal(programLotSchema.safeParse({ ...lot, imagePath: 'agent/abc123/foto.jpg', imagePaths: ['agent/abc123/foto.jpg'], catalogoIds: ['22222222-2222-4222-8222-222222222222'] }).success, true);
  assert.equal(programLotSchema.safeParse({ ...lot, imagePath: '3aa75c5b-c05f-41a3-9544-c5e798631501/9968dc90-05d1-4d28-a8d8-f469b9f09220.webp' }).success, true);
  assert.equal(programLotSchema.safeParse({ ...lot, imagePath: '../segredo.jpg' }).success, false);
  // 27/12/2026: foto do catálogo Prizm/Gold/Legends é origem real do lote;
  // rejeitá-la travava editar/reordenar o rascunho. Ver auction-program-photo-draft.test.mjs.
  assert.equal(programLotSchema.safeParse({ ...lot, imagePath: 'catalogo/prizm/SCO10.webp' }).success, true);
  assert.equal(programLotSchema.safeParse({ ...lot, imagePath: 'catalogo/prizm/SCO10.webp?v=silver20261217' }).success, true);
});
test('etiqueta: peso soma, maior caixa manda, sem cadastro mantém padrão', async () => {
  const { suggestedShipmentVolume, defaultShipmentVolume } = await load('src/lib/shipments.ts');
  const album = { peso_kg: 0.8, altura_cm: 5, largura_cm: 24, comprimento_cm: 32, caixa_indicada: 'caixa álbum' };
  const pacote = { peso_kg: 0.1, altura_cm: 2, largura_cm: 8, comprimento_cm: 13, caixa_indicada: 'caixa pequena' };
  assert.deepEqual(suggestedShipmentVolume([album, pacote]),
    { height: 5, width: 24, length: 32, weight: 0.9, caixa: 'caixa álbum' });
  assert.deepEqual(suggestedShipmentVolume([]), { ...defaultShipmentVolume(), caixa: null });
  assert.deepEqual(suggestedShipmentVolume([{ peso_kg: null, altura_cm: null, largura_cm: null, comprimento_cm: null, caixa_indicada: null }]),
    { ...defaultShipmentVolume(), caixa: null });
});
test('editar item: preço e medidas validados', async () => {
  const { parsePrecoCents, parsePositiveNumber } = await load('src/lib/catalog-item.ts');
  assert.equal(parsePrecoCents('45,90'), 4590);
  assert.equal(parsePrecoCents('45'), 4500);
  assert.equal(parsePrecoCents(''), null);
  assert.throws(() => parsePrecoCents('-1'));
  assert.equal(parsePositiveNumber('0,45', 'Peso', 100), 0.45);
  assert.equal(parsePositiveNumber('', 'Peso', 100), null);
  assert.throws(() => parsePositiveNumber('0', 'Peso', 100));
  assert.throws(() => parsePositiveNumber('-2', 'Altura', 300));
});
test('excluir item: vínculo ou saldo arquiva, livre exclui', async () => {
  const { catalogDeleteDecision } = await load('src/lib/catalog-item.ts');
  assert.deepEqual(catalogDeleteDecision({ qtyOnHand: 0, linkedLots: 0 }), { action: 'delete' });
  assert.equal(catalogDeleteDecision({ qtyOnHand: 0, linkedLots: 3 }).action, 'archive');
  assert.equal(catalogDeleteDecision({ qtyOnHand: 2, linkedLots: 0 }).action, 'archive');
});
