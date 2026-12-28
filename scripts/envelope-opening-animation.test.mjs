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

test("individual e lote alternam as faces de perfil, no relógio do giro", () => {
  const rules = room.replace(/\s+/g, "");
  assert.ok(rules.includes("50%{transform:rotateY(90deg)}"));
  for (const [side, start, end] of [["Back", 1, 0], ["Front", 0, 1]]) {
    const name = "room-face-" + side.toLowerCase();
    assert.ok(rules.includes(`@keyframes${name}{from{opacity:${start}}50%,to{opacity:${end}}}`));
    for (const selector of [
      `[data-reveal=turn].envelope-cardSpinner>.envelope-card${side}`,
      `.room-batch.room-stack-card>.room-stack-${side.toLowerCase()}`,
    ]) {
      assert.ok(rules.includes(selector), selector);
      const rule = rules.split(selector).at(-1).split("}")[0];
      assert.ok(rule.includes(`animation:${name}steps(1,end)both`));
      assert.ok(rule.includes("animation-duration:inherit!important"));
      assert.ok(rule.includes("animation-delay:inherit!important"));
    }
  }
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
