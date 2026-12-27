import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const studio = readFileSync(new URL("../src/components/concepts/envelope-studio.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/components/concepts/envelope-studio.css", import.meta.url), "utf8");
const demo = readFileSync(new URL("../src/lib/envelope-demo.ts", import.meta.url), "utf8");

test("pular animação revela direto, sem carta estreita girando com botões", () => {
  assert.match(studio, /finish\(true\)/);
  assert.match(studio, /data-skip=\{skipped\}/);
  assert.match(css, /\[data-skip=true\] \.envelope-cardSpinner \{ transition: none; \}/);
});

test("sequência sem salto: pacote congela, carta na frente, controles com altura estável", () => {
  assert.match(css, /animation-play-state: paused/);
  assert.match(css, /\[data-phase=opening\] \.envelope-revealCard \{ z-index: 4; \}/);
  assert.match(css, /\.envelope-inPanel \.envelope-controls \{ min-height: 279px;/);
  assert.match(studio, /setTimeout\(\(\) => finish\(\), 2500\)/);
  assert.match(studio, /Abrindo o próximo…/);
});

test("sorteio da simulação sorteia raridade e jogador a cada abertura", () => {
  // duas chamadas independentes de random por abertura, sem cache de reward
  assert.equal((demo.match(/random\(\)/g) ?? []).length, 2);
  assert.match(demo, /chances: \[45, 35, 14, 6\]/);
});
