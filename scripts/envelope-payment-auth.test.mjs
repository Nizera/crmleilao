import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as zod from 'zod';
import ts from 'typescript';
const compile=path=>ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const id='11111111-1111-4111-8111-111111111111';
function harness({authenticated=true,allowed=true}={}) {
 const owner='customer-a',row={id,customer_id:'customer-b',status:'pending'},lookups=[],provider=[];
 const db={from(){const filters={};const query={select(){return query;},eq(key,value){filters[key]=value;return query;},async single(){lookups.push({...filters});const valid=Object.entries(filters).every(([key,value])=>row[key]===value);return {data:valid?row:null,error:valid?null:{message:'not found'}};}};return query;}};
 const service={};vm.runInNewContext(compile('src/lib/envelopes-server.ts'),{exports:service,require:name=>name==='@/lib/supabase/admin'?{createAdminClient:()=>db}:{},AbortSignal,Date});
 const exports={};vm.runInNewContext(compile('src/app/actions/envelopes.ts'),{exports,require(name){
  if(name==='zod')return zod;
  if(name==='@/lib/dal')return {requireCustomer:async()=>{if(!authenticated)throw Error('login required');return {customer:{id:owner}};}};
  if(name==='@/lib/envelope-access-server')return {requireEnvelopeAccess:async()=>{if(!allowed)throw Error('access denied');}};
  if(name==='@/lib/ratelimit')return {allow:async()=>true};
  if(name==='@/lib/envelopes-server')return {getEnvelopeOrder:service.getEnvelopeOrder,ensureEnvelopePix:async order=>{provider.push(order);return order;},syncEnvelopeOrder:async()=>{}};
  return {rethrowIfRedirect(){},revalidatePath(){}};
 }});
 return {action:exports.getEnvelopePaymentAction,lookups,provider,row};
}
test('another customer payment identifier is rejected before any provider request',async()=>{
 const h=harness();const result=await h.action(id,{customerId:'customer-b'});
 assert.equal(result.ok,false);assert.equal(h.provider.length,0);
 assert.deepEqual(h.lookups,[{id,customer_id:'customer-a'}]);
});
test('unauthenticated and restricted accounts cannot look up payments',async()=>{
 for(const options of [{authenticated:false},{allowed:false}]){
  const h=harness(options);assert.equal((await h.action(id)).ok,false);assert.equal(h.lookups.length,0);assert.equal(h.provider.length,0);
 }
});
test('a forged browser identifier is runtime-validated while the owner can verify normally',async()=>{
 const h=harness();assert.equal((await h.action('<script>alert(1)</script>')).ok,false);assert.equal(h.lookups.length,0);
 h.row.customer_id='customer-a';const result=await h.action(id);assert.equal(result.ok,true);assert.equal(h.provider.length,1);
});
