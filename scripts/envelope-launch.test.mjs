import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

test('Virada: dois relógios, compra bloqueada até o servidor liberar, oferta de quatro', async () => {
  const start = Date.parse('2026-12-30T00:00:00Z');
  let now=0, timer, cursor, enabled=false;
  const initial={catalog:[],orders:[],units:[],enabled:true,serverNow:start-2000,freight:{status:'paid'}};
  const pack={id:'ano-novo',name:'Ano Novo das Legends',price_cents:3500,remaining:320,players:[]};
  const hooks=[], effects=[];
  const react={
    useRef(value){return hooks[cursor++]??={current:value};},
    useState(value){const cell=thisRef(typeof value==='function'?value():value);return [cell.current,v=>{cell.current=typeof v==='function'?v(cell.current):v;}];},
    useEffect(fn){effects.push(fn);},
  };
  const thisRef=react.useRef;
  const exports={};
  const deps={react,'react/jsx-runtime':jsx};
  const helpers={useEnvelopePayment:()=>({closePayment(){}}),envelopeCollectionOptions:[],envelopeMoney:String,clubSaving:()=>0,envelopePackImage:x=>x,
    getEnvelopePanelAction:async()=>({ok:true,data:{...initial,serverNow:start,catalog:enabled?[pack]:[]}})};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/components/client/envelope-panel.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,
    {exports,require:n=>deps[n]??helpers,Date:{parse:Date.parse,now:()=>now},setTimeout:fn=>{timer=fn;},crypto:{randomUUID:()=> 'test'}});
  function render(){
    cursor=0;
    const nodes=[];
    function walk(n){if(Array.isArray(n))return n.forEach(walk);if(n?.props){nodes.push(n.props);walk(n.props.children);}}
    walk(exports.EnvelopePanel({initial,customerId:'test'}));return nodes;
  }
  const times=()=>render().filter(p=>p.role==='timer').map(p=>p.children);
  const product=()=>render().find(p=>p.className?.includes('client-pack-choice'));
  assert.deepEqual(times(),['00:00:02','00:00:02']);
  effects[0]();now=1000;await timer();
  assert.deepEqual(times(),['00:00:01','00:00:01']);
  now=2000;await timer();assert.equal(product().disabled,true);
  enabled=true;await timer();assert.deepEqual(times(),[]);
  assert.equal(product().disabled,false);product().onClick();
  const offer=render().find(p=>p.children?.[0]?.props?.children==='Levar 4 por R$ 120');
  offer.onClick();
  assert.ok(render().some(p=>p.children==='12000'));
});
