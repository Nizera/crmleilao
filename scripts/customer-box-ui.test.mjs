import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';

function loadView(props) {
  const states = [];
  let cursor = 0;
  let refreshes = 0;
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync('src/components/client/customer-box.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(compiled, { exports, require(name) {
    if (name === 'react/jsx-runtime') return jsx;
    if (name === 'react') return {
      useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], value => { states[index] = value; }]; },
      useMemo: callback => callback(), useEffect() {}, useTransition: () => [false, callback => callback()],
    };
    if (name === 'next/link') return { default: 'a' };
    if (name === 'next/navigation') return { useRouter: () => ({ refresh: () => { refreshes++; } }) };
    if (name === 'lucide-react') return { Package: 'svg', RefreshCw: 'svg', Search: 'svg', Truck: 'svg' };
    if (name === '@/components/ui/button') return { Button: 'button' };
    if (name === '@/lib/lots') return { formatDateBR: day => day.split('-').reverse().join('/') };
    throw new Error(name);
  } });
  function render() { cursor = 0; return exports.CustomerBox(props); }
  function elements(node, predicate) {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(child => elements(child, predicate));
    return [...(predicate(node) ? [node] : []), ...elements(node.props?.children, predicate)];
  }
  return { render, elements, html: () => renderToStaticMarkup(render()), refreshes: () => refreshes };
}
const fixture = {
  items: [
    { id:'pending',code:'L1',title:'Mbappé lilás',kind:'Leilão',quantity:1,date:'2026-12-08',separated:false,shipmentId:null },
    { id:'label',code:'P1',title:'Neymar',kind:'Prêmio de rifa',quantity:1,date:'2026-12-08',separated:false,shipmentId:'label' },
    { id:'posted',code:'L2',title:'Messi',kind:'Leilão',quantity:1,separated:true,shipmentId:'posted' },
    { id:'delivered',code:'L3',title:'<img src=x onerror="alert(1)">',kind:'Leilão',quantity:1,separated:true,shipmentId:'delivered' },
  ],
  shipments: [
    {id:'label',code:'E1',status:'released',batch_date:'2026-12-08'},
    {id:'posted',code:'E2',status:'posted',batch_date:'2026-12-01'},
    {id:'delivered',code:'E3',status:'delivered',batch_date:'2026-11-24'},
  ],
};

test('a released label keeps unseparated items visible and search narrows the package contents', () => {
  const view = loadView(fixture);
  let html = view.html();
  assert.match(html, /Etiqueta emitida · aguardando postagem/);
  assert.match(html, /Aguardando registro de separação/);
  assert.match(html, /Envio programado · 08\/12\/2026/);
  assert.doesNotMatch(html, />Messi</);
  const input = view.elements(view.render(), node => node.type === 'input')[0];
  input.props.onChange({target:{value:'neymar'}});
  html = view.html();
  assert.match(html, /Neymar/);
  assert.doesNotMatch(html, /Mbappé/);
});

test('status tabs move between the right packages, escape item names and expose refresh', () => {
  const view = loadView(fixture);
  let buttons = view.elements(view.render(), node => node.type === 'button' && node.props['aria-pressed'] !== undefined);
  buttons[1].props.onClick();
  assert.match(view.html(), /Messi/);
  assert.doesNotMatch(view.html(), /Neymar/);
  buttons = view.elements(view.render(), node => node.type === 'button' && node.props['aria-pressed'] !== undefined);
  buttons[2].props.onClick();
  const html = view.html();
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img src=x/);
  const refresh = view.elements(view.render(), node => node.props?.['aria-label'] === 'Atualizar minha caixa')[0];
  refresh.props.onClick();
  assert.equal(view.refreshes(), 1);
});
