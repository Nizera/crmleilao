import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
const require=createRequire(import.meta.url);
const moduleUrl=s=>'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64');
const zod=JSON.stringify(pathToFileURL(require.resolve('zod')).href);
const phone=JSON.stringify(new URL('../src/lib/phone.ts',import.meta.url).href);
const identityUrl=moduleUrl((await readFile('src/lib/agent-auction.ts','utf8')).replace('"zod"',zod).replace('"./phone"',phone));
process.env.CRM_AGENT_OPERATOR_PHONES='5511999990001,5511999990002,5511999990003';
const schemaUrl=moduleUrl((await readFile('src/lib/agent-service.ts','utf8')).replace('"zod"',zod));
const invitesUrl=moduleUrl(await readFile('src/lib/invites.ts','utf8'));
const source=(await readFile('src/lib/agent-service-server.ts','utf8'))
 .replace('import "server-only";','')
 .replace('import { createAdminClient } from "@/lib/supabase/admin";','const createAdminClient=()=>globalThis.__serviceTestDb;')
 .replace('"@/lib/agent-auction"',JSON.stringify(identityUrl)).replace('"@/lib/phone"',phone)
 .replace('"./agent-service"',JSON.stringify(schemaUrl))
 .replace('import { raffleSchema } from "@/lib/raffles";','const raffleSchema={parse:v=>v};')
 .replace('"@/lib/invites"',JSON.stringify(invitesUrl))
 .replace('import { agentAccess } from "./agent-access-server";','const agentAccess=()=>{throw new Error("unexpected access");};')
 .replace('import { siteUrl } from "./lots";','const siteUrl=()=>"https://panel.test";');
assert.ok(!source.includes('@/'));
const {runService,serviceActor}=await import(moduleUrl(source));
const {serviceRequestSchema}=await import(schemaUrl);
const request=(extra={})=>serviceRequestSchema.parse({instance:'test',participant:'5511988887777@s.whatsapp.net',messageId:'one',action:'lots',...extra});
test('API deriva cadastro e papel do remetente, e recusa escopo administrativo sem vínculo',async t=>{
 t.after(()=>delete globalThis.__serviceTestDb);const calls=[];let binding=null;let ambiguous=false;
 globalThis.__serviceTestDb={from(){let candidates=[];return {select(){return this;},in(k,v){candidates=v;return this;},eq(){return this;},async maybeSingle(){return {data:binding,error:null};},then(resolve){resolve({data:ambiguous?[{id:'customer-a'},{id:'customer-b'}]:[{id:'customer-a',name:'Carlos',phone_e164:candidates[0],auth_user_id:null}],error:null});}};},async rpc(name,args){calls.push({name,args});return {data:{count:1,amount:45,pendingAmount:45,items:[{code:'L01',title:'Davies',arremate_value:45,status:'pending_payment'}]},error:null};}};
 const response=await runService(request({query:'telefone de outra pessoa'}));assert.match(response.text,/Davies/);assert.equal(calls[0].args.p_customer,'customer-a');assert.equal(calls[0].args.p_admin_phone,null);
 const denied=await runService(request({scope:'admin'}));assert.match(denied.text,/administrativo/);assert.equal(calls.length,1);
 const cannotWrite=await runService(request({action:'prepare',kind:'create_lot'})).catch(e=>e);assert.match(cannotWrite.message,/não permite/);
 ambiguous=true;const conflict=await runService(request());assert.match(conflict.text,/confirmar seu cadastro/);assert.equal(calls.length,1);ambiguous=false;
 const unknown=await serviceActor(request({participant:'10001@lid'}));assert.equal(unknown.role,'visitor');
 binding={profile:{id:'operator-profile',name:'Daniel',role:'viewer'}};
 await runService(request({participant:'5511999990001@s.whatsapp.net',scope:'admin',action:'pending'}));assert.equal(calls.at(-1).args.p_customer,null);assert.equal(calls.at(-1).args.p_admin_phone,'5511999990001');
 await assert.rejects(runService(request({action:'prepare',kind:'edit_customer'})),/não permite/);
});
test('entrada estrita rejeita identidade injetada e período inválido',()=>{
 assert.throws(()=>request({customerId:'someone-else'}));assert.throws(()=>request({from:'2026-12-04',to:'2026-12-01'}));assert.throws(()=>request({from:'2026-02-30'}));
});
