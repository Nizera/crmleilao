import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

const code=ts.transpileModule(fs.readFileSync('src/app/(client)/painel/(app)/envelopes/page.tsx','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText;
function harness({allowed=true,pilot=true,simulation=false,environment='production'}={}) {
  let loads=0;
  const exports={};
  vm.runInNewContext(code,{exports,process:{env:{NODE_ENV:environment}},require(name){
    if(name==='lucide-react')return {};
    if(name==='react/jsx-runtime')return jsx;
    if(name==='next/navigation')return {notFound(){throw new Error('not found')}};
    if(name==='next/link')return {default:'a'};
    if(name==='@/lib/dal')return {requireCustomer:async()=>({customer:{id:'session-customer'}})};
    if(name==='@/lib/envelope-access-server')return {canUseEnvelopeSimulation:async id=>{assert.equal(id,'session-customer');return simulation;},getEnvelopeAccess:async id=>{assert.equal(id,'session-customer');return {allowed,pilot_only:pilot}}};
    if(name==='@/lib/envelopes-server')return {loadActiveEnvelopeCatalogIds:async()=>['lendas','estrelas','desafiante'],loadEnvelopePanel:async id=>{assert.equal(id,'session-customer');loads++;return {}}};
    if(name.includes('envelope-collection'))return {ClientEnvelopeCollection:'free-simulator'};
    if(name.includes('envelope-panel'))return {EnvelopePanel:'paid-panel'};
    throw new Error(name);
  }});
  function find(node,type){
    if(Array.isArray(node))return node.some(child=>find(child,type));
    return node&&typeof node==='object'&&(node.type===type||find(node.props?.children,type));
  }
  return {page:mode=>exports.default({searchParams:Promise.resolve({modo:mode,customer_id:'forged-customer'})}),loads:()=>loads,find};
}
test('production uses real purchases for authorized accounts',async()=>{
  const h=harness(),page=await h.page();
  assert.ok(h.find(page,'paid-panel'));
  assert.equal(h.loads(),1);
});
test('an explicit real-purchase mode preserves existing paid orders',async()=>{
  const h=harness(),page=await h.page('compra');
  assert.ok(h.find(page,'paid-panel'));assert.equal(h.loads(),1);
});
test('outsiders cannot enable free simulation through URL parameters',async()=>{
  for(const mode of [undefined,'teste','compra']){
    const h=harness({allowed:false});await assert.rejects(h.page(mode),/not found/);assert.equal(h.loads(),0);
  }
});
test('future public launch retains real checkout even if teste is requested',async()=>{
  const h=harness({pilot:false}),page=await h.page('teste');
  assert.ok(h.find(page,'paid-panel'));assert.equal(h.loads(),1);
});
test('development simulation still works for an authorized account',async()=>{
  const h=harness({pilot:false,environment:'development'}),page=await h.page('teste');
  assert.ok(h.find(page,'free-simulator'));assert.equal(h.loads(),0);
});

test('only an allowlisted administrator defaults to isolated production simulation',async()=>{
  const h=harness({simulation:true,pilot:false}),page=await h.page();
  assert.ok(h.find(page,'free-simulator'));assert.equal(h.loads(),0);
  const real=await h.page('real');assert.ok(h.find(real,'paid-panel'));assert.equal(h.loads(),1);
});

test('a public customer cannot opt into administrative simulation by URL',async()=>{
  const h=harness({simulation:false,pilot:false}),page=await h.page('teste');
  assert.ok(h.find(page,'paid-panel'));assert.ok(!h.find(page,'free-simulator'));assert.equal(h.loads(),1);
});
