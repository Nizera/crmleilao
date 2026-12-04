import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

function componentHarness(batch, count = 25, single = () => {}, initialIds = []) {
  const states = [];
  let cursor = 0;
  const ref = value => states[cursor++] ??= { current: value };
  const react = {
    useRef: ref, useEffect() {},
    useState(value) { const cell = ref(typeof value === "function" ? value() : value); return [cell.current, v => { cell.current = v; }]; },
  };
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync("src/components/client/envelope-stack.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {exports, window: {matchMedia: () => ({matches: true})}, require: name => name === "react" ? react : name === "react/jsx-runtime" ? jsx : {envelopeImage: () => "/card", envelopeRewardImage: () => "/card", useEnvelopeSound: () => [false, () => {}], envelopePackImage: value => value}});
  const items = Array.from({ length: count }, (_, i) => ({
    id: String(i), type: i < 10 ? "lendas" : "estrelas", name: i < 10 ? "Lendas" : "Estrelas", image: "/pack",
  }));
  function render() {
    cursor = 0;
    const tree = exports.EnvelopeStack({ items, batch, single, initialIds, empty: null });
    const nodes = [];
    function walk(value) {
      if (Array.isArray(value)) return value.forEach(walk);
      if (!value?.props) return;
      nodes.push(value); walk(value.props.children);
    }
    walk(tree);
    return nodes;
  }
  return render;
}

test("confirmacao da compra seleciona apenas os pacotes pagos e aguarda o gesto de abertura", async () => {
  let calls=0;
  const render=componentHarness(async ids => {
    calls++;assert.deepEqual(Array.from(ids),["2","3"]);
    return ids.map(()=>({player:"Messi",rarity:"Dourada"}));
  },25,()=>assert.fail("abertura individual inesperada"),["2","3"]);
  const studio=render().find(n=>n.props.onBatchOpen);
  assert.equal(studio.props.packCount,2);assert.equal(calls,0);
  await studio.props.onBatchOpen(false);assert.equal(calls,1);
});

test("10 Lendas e 15 Estrelas formam duas pilhas e um único gesto abre só a selecionada", async () => {
  let calls = 0;
  const render = componentHarness(async ids => {
    calls++; assert.deepEqual(Array.from(ids), Array.from({length: 10}, (_, i) => String(i)));
    return ids.map(() => ({player: "Messi", rarity: "Dourada"}));
  });
  const rows = render().filter(n => n.props.className === "pack-inventory-card");
  assert.equal(rows.length, 2);
  render().find(n => n.props.children?.[0] === "Abrir todos (").props.onClick();
  const studio = render().find(n => n.props.onBatchOpen);
  assert.equal(studio.props.packCount, 10);
  assert.equal(calls, 0);
  await studio.props.onBatchOpen(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.ok(render().some(n => n.type === "b" && n.props.children[1] === 10));
});

test("um pacote leva direto à abertura individual", () => {
  const opened = [];
  const render = componentHarness(() => assert.fail("abertura em lote inesperada"), 1, id => opened.push(id));
  render().find(n => n.props.children === "Abrir pacotinho").props.onClick();
  assert.deepEqual(opened, ["0"]);
});

test("falha de rede permite retomar a mesma seleção", async () => {
  let calls=0;
  const render=componentHarness(async ids => {
    calls++;
    if(calls===1)throw new Error("rede indisponível");
    return ids.map(()=>({player:"Messi",rarity:"Prata"}));
  });
  render().find(n=>n.props.children?.[0]==="Abrir todos (").props.onClick();
  await render().find(n=>n.props.onBatchOpen).props.onBatchOpen(false);
  assert.ok(render().some(n=>n.props.role==="alert"));
  await render().find(n=>n.props.children==="Retomar abertura").props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  assert.ok(render().some(n=>n.props.className==="pack-result-grid"));
});
