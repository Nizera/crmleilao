import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/lot-sticker-image.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const lib = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const { STICKER_PLAYERS, STICKER_RARITIES, stickerRows, stickerCardRects, suggestedLotTitle } = lib;

test('catálogo tem 20 jogadores × 4 raridades = 80 figurinhas', () => {
  assert.equal(STICKER_PLAYERS.length, 20);
  assert.equal(STICKER_RARITIES.length, 4);
  assert.equal(new Set(STICKER_PLAYERS.map(p => p.key)).size, 20);
});

test('linhas de até 4, última incompleta centralizada', () => {
  assert.deepEqual(stickerRows(1), [1]);
  assert.deepEqual(stickerRows(4), [4]);
  assert.deepEqual(stickerRows(5), [4, 1]);
  assert.deepEqual(stickerRows(6), [4, 2]);
  assert.deepEqual(stickerRows(7), [4, 3]);
  assert.deepEqual(stickerRows(8), [4, 4]);
  assert.deepEqual(stickerRows(9), [4, 4, 1]);
  for (let n = 1; n <= 12; n++) {
    const rects = stickerCardRects(n);
    assert.equal(rects.length, n);
    // Todas dentro da área útil do canvas 1080×1080, sem sobreposição horizontal na linha.
    for (const r of rects) {
      assert.ok(r.x >= 60 && r.x + r.w <= 1020, `n=${n} x fora da área`);
      assert.ok(r.y >= 250 && r.y + r.h <= 1020, `n=${n} y fora da área`);
    }
    // Cada linha centralizada em 540.
    const byRow = new Map();
    for (const r of rects) byRow.set(Math.round(r.y), [...(byRow.get(Math.round(r.y)) ?? []), r]);
    for (const row of byRow.values()) {
      const left = Math.min(...row.map(r => r.x));
      const right = Math.max(...row.map(r => r.x + r.w));
      assert.ok(Math.abs((left + right) / 2 - 540) < 1, `n=${n} linha não centralizada`);
    }
  }
  // A 5ª figurinha fica abaixo das 4 de cima, centralizada sozinha.
  const five = stickerCardRects(5);
  assert.ok(five[4].y > five[0].y);
  assert.ok(Math.abs(five[4].x + five[4].w / 2 - 540) < 1);
});

test('título sugerido por quantidade e raridade', () => {
  const sel = (...items) => items.map(([player, rarity]) => ({ player, rarity }));
  assert.equal(suggestedLotTitle(sel(['kylianmbappe', 'prata'])), 'MBAPPE PRATA');
  assert.equal(suggestedLotTitle(sel(['lionelmessi', 'dourada'], ['cristianoronaldo', 'dourada'])),
    'DUPLA OURO MESSI E CR7');
  assert.equal(suggestedLotTitle(sel(['lionelmessi', 'dourada'], ['kylianmbappe', 'prata'], ['lamineyamal', 'lilas'])),
    'MESSI OURO, MBAPPE PRATA, YAMAL LILÁS');
  assert.equal(suggestedLotTitle(sel(
    ['lionelmessi', 'dourada'], ['cristianoronaldo', 'dourada'], ['lamineyamal', 'dourada'],
    ['viniciusjunior', 'dourada'], ['erlinghaaland', 'dourada'])),
    'QUINTETO OURO MESSI, CR7, YAMAL, VINI JR E HAALAND');
  assert.equal(suggestedLotTitle([]), '');
});

test('seletor está ligado ao formulário mantendo upload manual', async () => {
  const form = await readFile(new URL('../src/components/admin/auction-program-form.tsx', import.meta.url), 'utf8');
  assert.match(form, /LotStickerPicker/);
  assert.match(form, /Montar com figurinhas/);
  assert.match(form, /Anexar foto|Trocar foto/);
  // No celular o seletor abre abaixo dos campos: o toque precisa rolar até
  // ele e dar retorno visual, senão parece que o botão não faz nada.
  assert.match(form, /scrollIntoView/);
  assert.match(form, /aria-expanded=\{pickerLot===l\.id\}/);
  assert.match(form, /Fechar figurinhas/);
  const picker = await readFile(new URL('../src/components/admin/lot-sticker-picker.tsx', import.meta.url), 'utf8');
  assert.match(picker, /Arena Dourada/);
  assert.match(picker, /envelopeImage/);
});
