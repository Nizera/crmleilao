import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

function componentHarness(batch, count = 25, single = () => {}) {
  const states = [];
  let cursor = 0;
  const ref = value => states[cursor++] ??= { current: value };
  const react = {
    useRef: ref, useEffect() {},
    useState(value) { const cell = ref(value); return [cell.current, v => { cell.current = v; }]; },
  };
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync("src/components/client/envelope-stack.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {exports, window: {matchMedia: () => ({matches: true})}, require: name => name === "react" ? react : name === "react/jsx-runtime" ? jsx : {envelopeImage: () => "/card"}});
  const items = Array.from({ length: count }, (_, i) => ({
    id: String(i), type: i < 10 ? "lendas" : "estrelas", name: i < 10 ? "Lendas" : "Estrelas", image: "/pack",
  }));
  function render() {
    cursor = 0;
    const tree = exports.EnvelopeStack({ items, batch, single, empty: null });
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

test("10 Lendas e 15 Estrelas formam duas pilhas e um único gesto abre só a selecionada", async () => {
  let calls = 0;
  const render = componentHarness(async ids => {
    calls++; assert.deepEqual(Array.from(ids), Array.from({length: 10}, (_, i) => String(i)));
    return ids.map(() => ({player: "Messi", rarity: "Dourada"}));
  });
  const rows = render().filter(n => n.props.className === "pack-inventory-card");
  assert.equal(rows.length, 2);
  rows[0].props.onClick();
  render().find(n => n.props.children?.[0] === "Abrir todos (").props.onClick();
  assert.equal(calls, 0);
  assert.equal(render().find(n => n.props.className === "pack-line-deck").props.children[0].length, 10);
  const stack = render().find(n => n.props.className === "pack-line-seal");
  const event = x => ({clientX: x, clientY: 0, pointerId: 1, currentTarget: {clientWidth: 160, setPointerCapture() {}}});
  stack.props.onPointerDown(event(10)); stack.props.onPointerUp(event(18));
  assert.equal(calls, 0);
  stack.props.onPointerDown(event(10)); stack.props.onPointerUp(event(90));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.ok(render().some(n => n.type === "b" && n.props.children[1] === 10));
});

test("um pacote leva direto à abertura individual", () => {
  const opened = [];
  const render = componentHarness(() => assert.fail("abertura em lote inesperada"), 1, id => opened.push(id));
  render().find(n => n.props.className === "pack-inventory-card").props.onClick();
  assert.deepEqual(opened, ["0"]);
});
