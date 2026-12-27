import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/lot-price-guide.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { lotPriceGuide, assessLotPrice } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const guide = (title, extra = {}) => lotPriceGuide({ title, ...extra });

test('Gold Crumple: avulsa jogador R$ 30, dupla R$ 50 (casos de 2026-12-27)', () => {
  assert.equal(guide('GOLD CRUMPLE BRA10 NEYMAR JR').suggestedCents, 3000);
  assert.equal(guide('GOLD CRUMPLE BRA10 NEYMAR JR, GOLD CRUMPLE ARG17 LIONEL MESSI').suggestedCents, 5000);
  // Hoje a avulsa foi montada a R$ 35: o guia avisa que está acima, sem bloquear.
  const assessment = assessLotPrice(guide('GOLD CRUMPLE BRA10 NEYMAR JR'), 3500);
  assert.equal(assessment.status, 'acima');
  assert.match(assessment.message, /não bloqueia/);
  assert.equal(assessLotPrice(guide('GOLD CRUMPLE BRA10 NEYMAR JR'), 3000).status, 'ok');
});

test('Prizm: avulsa comum R$ 35, nome forte R$ 40, dupla comum R$ 50', () => {
  assert.equal(guide('PRIZM BRA14 RODRYGO').suggestedCents, 3500);
  assert.equal(guide('PRIZM ARG17 LIONEL MESSI').suggestedCents, 4000);
  assert.equal(guide('PRIZM FRA10 KYLIAN MBAPPE').label, 'Prizm avulsa nome forte');
  assert.equal(guide('PRIZM BRA14 RODRYGO, PRIZM BRA15 RAPHINHA').suggestedCents, 5000);
  // Hoje a dupla foi montada a R$ 55: acima do padrão de R$ 50.
  assert.equal(assessLotPrice(guide('PRIZM BRA14 RODRYGO, PRIZM BRA15 RAPHINHA'), 5500).status, 'acima');
});

test('Prizm perfilada (código 13) R$ 70 e escudo (código 1) R$ 55–65, acima de jogador', () => {
  const perfilada = guide('PRIZM BRA13 TEAM PHOTO');
  assert.equal(perfilada.suggestedCents, 7000);
  // Hoje a perfilada foi montada a R$ 65: abaixo do padrão de R$ 70.
  assert.equal(assessLotPrice(perfilada, 6500).status, 'abaixo');
  assert.equal(assessLotPrice(perfilada, 7000).status, 'ok');

  const escudo = guide('PRIZM BRA1 TEAM LOGO');
  assert.deepEqual(escudo.rangeCents, [5500, 6500]);
  assert.equal(assessLotPrice(escudo, 5500).status, 'ok');
  assert.equal(assessLotPrice(escudo, 6500).status, 'ok');
  assert.equal(assessLotPrice(escudo, 4000).status, 'abaixo');
  assert.equal(assessLotPrice(escudo, 7000).status, 'acima');
});

test('Gold Crumple escudo/perfilada: sem preço fechado, mas acima da avulsa de jogador', () => {
  const escudo = guide('GOLD CRUMPLE BRA1 TEAM LOGO');
  assert.equal(escudo.suggestedCents, null);
  assert.equal(assessLotPrice(escudo, 3000).status, 'abaixo');
  assert.equal(assessLotPrice(escudo, 4500).status, 'sem-padrao');
  assert.equal(assessLotPrice(guide('GOLD CRUMPLE BRA13 TEAM PHOTO'), 2500).status, 'abaixo');
});

test('Legends: pares com preço histórico fechado', () => {
  assert.equal(guide('MESSI BRONZE, MESSI LILÁS').suggestedCents, 4500);
  assert.equal(guide('VINI JR OURO, VINI JR LILÁS').suggestedCents, 7500);
  assert.equal(guide('YAMAL OURO, YAMAL BRONZE').suggestedCents, 9500);
  assert.equal(guide('HAALAND OURO, HAALAND PRATA').suggestedCents, 10000);
  assert.equal(guide('MBAPPE PRATA, MBAPPE BRONZE').suggestedCents, 7000);
  assert.equal(guide('BELLINGHAM OURO, BELLINGHAM BRONZE').suggestedCents, 6500);
  // Dourada é a mesma raridade que Ouro no título.
  assert.equal(guide('HAALAND DOURADA, HAALAND PRATA').suggestedCents, 10000);
});

test('Legends: par Ouro/Prata genérico R$ 70 e CR7 Prata avulsa R$ 100', () => {
  assert.equal(guide('SALAH OURO, SALAH PRATA').suggestedCents, 7000);
  assert.equal(guide('CR7 PRATA').suggestedCents, 10000);
  assert.equal(guide('CRISTIANO RONALDO PRATA').suggestedCents, 10000);
});

test('preço alterado de propósito só avisa, nunca bloqueia (Gustavo Gomez e Luis Díaz de hoje)', () => {
  // Sem padrão fechado para a combinação, o guia não inventa preço nem trava.
  const diaz = guide('DIAZ OURO');
  assert.equal(diaz.suggestedCents, null);
  assert.equal(assessLotPrice(diaz, 15000).status, 'sem-padrao');
  // Com padrão fechado, valor bem acima é aviso "acima", com saída explícita.
  const assessment = assessLotPrice(guide('PRIZM BRA14 RODRYGO'), 13000);
  assert.equal(assessment.status, 'acima');
  assert.match(assessment.message, /Se foi de propósito, pode manter/);
});

test('Variedades: usa o preço de referência do catálogo quando vinculado', () => {
  const comRef = guide('ÁLBUM DOURADO + 10 PACOTES', { catalogoIds: ['x'], referenceCents: 3500 });
  assert.equal(comRef.format, 'variedades');
  assert.equal(comRef.suggestedCents, 3500);
  assert.equal(assessLotPrice(comRef, 5000).status, 'acima');
  const semRef = guide('ÁLBUM DOURADO + 10 PACOTES', { catalogoIds: ['x'] });
  assert.equal(semRef.suggestedCents, null);
});

test('sem título não sugere nada; título desconhecido não inventa padrão', () => {
  assert.equal(lotPriceGuide({ title: '' }), null);
  const desconhecido = guide('LOTE ESPECIAL SURPRESA');
  assert.equal(desconhecido.format, 'desconhecido');
  assert.equal(desconhecido.suggestedCents, null);
});
