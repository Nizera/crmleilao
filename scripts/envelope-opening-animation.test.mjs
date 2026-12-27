import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const studio = readFileSync(new URL("../src/components/concepts/envelope-studio.tsx", import.meta.url), "utf8");
const room = readFileSync(new URL("../src/components/client/pack-room.css",import.meta.url),"utf8");
const css = readFileSync(new URL("../src/components/concepts/envelope-studio.css", import.meta.url), "utf8");
const demo = readFileSync(new URL("../src/lib/envelope-demo.ts", import.meta.url), "utf8");

test("pular animação revela direto, sem carta estreita girando com botões", () => {
  assert.match(studio, /finish\(true\)/);
  assert.match(studio, /data-skip=\{skipped\}/);
  assert.match(room, /\[data-skip=true\] \.envelope-cardSpinner \{ transition: none; \}/);
});

test("a carta sai pelo verso e termina pelo evento do giro de 3,2 segundos",()=>{
  assert.ok(studio.includes("setStep(\"back\")"));
  assert.ok(studio.includes("setTimeout(turnCard,1600)"));
  assert.ok(studio.includes('event.animationName==="room-turn"'));
  assert.ok(room.includes("room-turn 3.2s linear both"));
  assert.ok(room.includes("room-turn 3.2s .85s linear both"));
  assert.ok(css.includes("envelope-cardSpinner"));
});

test("sorteio da simulação sorteia raridade e jogador a cada abertura", () => {
  // duas chamadas independentes de random por abertura, sem cache de reward
  assert.equal((demo.match(/random\(\)/g) ?? []).length, 2);
  assert.match(demo, /chances: \[45, 35, 14, 6\]/);
});

test("o segundo toque em Abrir não pode pular a animação durante o primeiro segundo", () => {
  assert.match(studio, /disabled=\{!canSkip\} onClick=\{\(\)=>finish\(true\)\}/);
  assert.match(studio, /if \(phase !== "opening" \|\| step !== "unseal" \|\| onBatchOpen\) return;/);
  assert.match(studio, /setTimeout\(\(\) => setCanSkip\(true\), 1000\)/);
  assert.match(studio, /clearTimeout\(unlockSkip\)/);
  assert.match(studio, /setCanSkip\(false\)/);
});
