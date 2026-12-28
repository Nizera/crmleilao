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
  render().find(n => n.props.children?.[0] === "Abrir em lote (").props.onClick();
  const studio = render().find(n => n.props.onBatchOpen);
  assert.equal(studio.props.packCount, 10);
  assert.equal(calls, 0);
  await studio.props.onBatchOpen(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  const tools = render().find(n=>n.props.className==="room-tools");
  assert.ok(tools.props.children.every(button=>button.props.disabled), "segundo toque não deve ativar controles do lote");
  render().find(n=>n.props.children==="Ver resumo").props.onClick();
  assert.ok(render().some(n => n.type === "b" && n.props.children[1] === 10));
});

test("um pacote leva direto à abertura individual", () => {
  const opened = [];
  const render = componentHarness(() => assert.fail("abertura em lote inesperada"), 1, id => opened.push(id));
  render().find(n => n.props.children === "Selecionar pacote").props.onClick();
  assert.deepEqual(opened, ["0"]);
});

test("falha de rede permite retomar a mesma seleção", async () => {
  let calls=0;
  const render=componentHarness(async ids => {
    calls++;
    if(calls===1)throw new Error("rede indisponível");
    return ids.map(()=>({player:"Messi",rarity:"Prata"}));
  });
  render().find(n=>n.props.children?.[0]==="Abrir em lote (").props.onClick();
  await render().find(n=>n.props.onBatchOpen).props.onBatchOpen(false);
  assert.ok(render().some(n=>n.props.role==="alert"));
  await render().find(n=>n.props.children==="Retomar abertura").props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  render().find(n=>n.props.children==="Ver resumo").props.onClick();
  assert.ok(render().some(n=>n.props.className==="pack-result-grid"));
});

test("filtros separam a primeira descoberta das cópias da mesma variante",async()=>{
  const render=componentHarness(async()=>["new","duplicate","duplicate"].map(discovery=>({
    player:"Messi",rarity:"Bronze",discovery,progress:{owned:1,total:28}
  })),3,undefined,["0","1","2"]);
  await render().find(n=>n.props.onBatchOpen).props.onBatchOpen(false);
  render().find(n=>n.props.children==="Ver resumo").props.onClick();
  const count=()=>render().find(n=>n.type==="b").props.children[1];
  assert.equal(count(),3);
  assert.equal(render().find(n=>n.props.fresh===1).props.result.progress.owned,1);
  for(const [label,total] of [["Novas",1],["Repetidas",2],["Todas",3]]){
    render().find(n=>n.props.children===label).props.onClick();
    assert.equal(count(),total);
  }
});

test("lote parcial espera o giro, revela uma por vez e só então avança ao resumo",async()=>{
  let opened=[];
  const render=componentHarness(async ids=>{
    opened=Array.from(ids);
    return ["Primeira","Segunda"].map(player=>({player,rarity:"Bronze",discovery:"new",progress:{owned:2,total:28}}));
  },5,undefined,["0","1","2","3","4"]);
  const studio=()=>render().find(n=>n.props.onBatchOpen).props;
  const select=studio().batchSize.props.children.find(n=>n.type==="select");
  select.props.onChange({target:{value:"2"}});
  assert.equal(studio().packCount,2);
  await studio().onBatchOpen(false,false);
  assert.deepEqual(opened,["0","1"]);
  const end=(name,animationName)=>{
    const target={};
    render().find(n=>n.props.className===name).props.onAnimationEnd({target,currentTarget:target,animationName});
  };
  const visible=()=>render().filter(n=>n.type==="strong").map(n=>n.props.children);
  for(const name of ["Primeira","Segunda"]){
    assert.deepEqual(visible(),[]);
    end("sequence-slide","sequence-in");
    assert.deepEqual(visible(),[]);
    end("room-stack-card","room-turn");
    assert.deepEqual(visible(),[name]);
    end("sequence-slide","sequence-out");
  }
  assert.ok(render().some(n=>n.props.className==="pack-result-grid"));
});

test("brinde não acrescenta progresso ou repetida no resumo de um lote misto",async()=>{
  const paid={player:"Messi",rarity:"Bronze",discovery:"new",progress:{owned:1,total:28}};
  const gift={player:"Messi",rarity:"Bronze",gift:true};
  for(const results of [[paid,gift],[gift,gift]]){
    const render=componentHarness(async()=>results,2,undefined,["0","1"]);
    await render().find(n=>n.props.onBatchOpen).props.onBatchOpen(false,false);
    render().find(n=>n.props.children==="Ver resumo").props.onClick();
    const progress=render().find(n=>n.props.result);
    assert.ok(render().some(n=>n.props.children==="Brinde"));
    if(results[0]===paid){
      assert.equal(progress.props.result,paid);
      assert.equal(progress.props.fresh,1);
      assert.equal(render().find(n=>n.props.status==="new").props.extra,0);
    }else assert.equal(progress,undefined);
  }
});
