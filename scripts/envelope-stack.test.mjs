import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

function componentHarness(batch) {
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
  vm.runInNewContext(code, {exports, window: {matchMedia: () => ({matches: false})}, require: name => name === "react" ? react : name === "react/jsx-runtime" ? jsx : {envelopeImage: () => "/card"}});
  const items = Array.from({ length: 25 }, (_, i) => ({
    id: String(i), type: i < 10 ? "lendas" : "estrelas", name: i < 10 ? "Lendas" : "Estrelas", image: "/pack",
  }));
  function render() {
    cursor = 0;
    const tree = exports.EnvelopeStack({ items, batch, single() {}, empty: null });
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
  const rows = render().filter(n => n.props.className === "pack-stack-row");
  assert.equal(rows.length, 2);
  rows[0].props.onClick();
  const stack = render().find(n => n.props.className === "pack-stack-stage");
  const event = x => ({clientX: x, pointerId: 1, currentTarget: {setPointerCapture() {}}});
  stack.props.onPointerDown(event(10)); stack.props.onPointerUp(event(18));
  assert.equal(calls, 0);
  stack.props.onPointerDown(event(10)); stack.props.onPointerUp(event(90));
  const button = render().find(n => n.props.children === "Ver resumo");
  await Promise.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  const skip = button ?? render().find(n => n.props.children === "Ver resumo");
  skip.props.onClick();
  assert.ok(render().some(n => n.type === "b" && n.props.children[1] === 10));
});
