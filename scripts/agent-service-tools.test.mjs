import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import ts from 'typescript';
const require=createRequire(import.meta.url);
const moduleUrl=s=>'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64');
const zod=JSON.stringify(pathToFileURL(require.resolve('zod')).href),phone=JSON.stringify(new URL('../src/lib/phone.ts',import.meta.url).href);
const identityUrl=moduleUrl((await readFile('src/lib/agent-auction.ts','utf8')).replace('"zod"',zod).replace('"./phone"',phone));
process.env.CRM_AGENT_OPERATOR_PHONES='5511999990001,5511999990002,5511999990003';
const schemaUrl=moduleUrl((await readFile('src/lib/agent-service.ts','utf8')).replace('"zod"',zod));
const invitesUrl=moduleUrl(await readFile('src/lib/invites.ts','utf8'));
const source=(await readFile('src/lib/agent-service-server.ts','utf8')).replace('import "server-only";','')
 .replace('import { createAdminClient } from "@/lib/supabase/admin";','const createAdminClient=()=>globalThis.__serviceToolsDb;')
 .replace('"@/lib/agent-auction"',JSON.stringify(identityUrl)).replace('"@/lib/phone"',phone).replace('"./agent-service"',JSON.stringify(schemaUrl))
 .replace('import { raffleSchema } from "@/lib/raffles";','const raffleSchema={parse:v=>v};').replace('"@/lib/invites"',JSON.stringify(invitesUrl))
 .replace('import { agentAccess } from "./agent-access-server";','const agentAccess=()=>{throw new Error("unexpected access");};')
 .replace('import { siteUrl } from "./lots";','const siteUrl=()=>"https://panel.test";');
const {runService}=await import(moduleUrl(source));const {serviceRequestSchema}=await import(schemaUrl);

function fixture(t){
 const ids={daniel:randomUUID(),carlos:randomUUID(),maria:randomUUID(),edilene:randomUUID(),photo:randomUUID()};
 const client=(id,name,phone,email)=>({id,name,phone_e164:phone,email,auth_user_id:'active',updated_at:'2026-12-05T15:00:00Z'});
 const tables={customers:[client(ids.daniel,'Daniel','+5511999990001','daniel@example.com'),client(ids.carlos,'Carlos','+5511988887777','carlos@example.com'),client(ids.maria,'Maria','+5511977776666','maria@example.com'),client(ids.edilene,'Edilene','+5511966665555','edilene@example.com')],
  agent_operator_bindings:[{phone:'5511999990001',active:true,profile:{id:ids.daniel,name:'Daniel',role:'owner'}}],
  customer_access_state:[{customer_id:ids.carlos,warning_count:3,blocked_at:'2026-12-04T15:00:00Z'}],
  customer_access_events:[{customer_id:ids.carlos,kind:'warning',reason:'Prazo de pagamento expirado.',created_at:'2026-12-04T15:00:00Z'}],
  lots:[{id:randomUUID(),code:'3714E5A6',customer_id:ids.edilene,title:'Kit',status:'paid',arremate_value:60,payment_expired_at:null},{id:randomUUID(),code:'919E743A',customer_id:ids.edilene,title:'Pacote',status:'cancelled',arremate_value:120,payment_expired_at:null},{id:randomUUID(),code:'AAAABBBB',customer_id:ids.carlos,title:'Carlos lot',status:'cancelled',arremate_value:45,payment_expired_at:'2026-12-04T16:00:00Z'}],
  internal_notes:[],agent_service_operations:[],agent_service_media:[{id:ids.photo,phone:'5511999990001',path:'agent-service/photo.png'}],app_settings:[{id:true,shipping_weekday:2}]};
 tables.internal_notes.push({entity_type:'lot',entity_id:tables.lots[2].id,body:'Observação interna confidencial.'});const calls=[];
 globalThis.__serviceToolsDb={from(table){const filters=[],orders=[];let start=0,end=Infinity,options={},inserted=null,updates=null;
  const q={select(columns,opts){options=opts??{};calls.push({table,columns,options});return this;},eq(k,v){filters.push(r=>r[k]===v);return this;},in(k,v){filters.push(r=>v.includes(r[k]));return this;},
   ilike(k,v){const pieces=[];for(let i=0;i<v.length;i++){if(v[i]==='\\'&&i+1<v.length)pieces.push(v[++i].replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));else pieces.push(v[i]==='%'?'.*':v[i]==='_'?'.':v[i].replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));}const re=new RegExp('^'+pieces.join('')+'$','i');filters.push(r=>re.test(r[k]??''));return this;},
   order(k,{ascending=true}={}){orders.push({k,ascending});return this;},range(a,b){start=a;end=b+1;return this;},limit(n){end=n;return this;},
   insert(value){inserted=structuredClone({...value,id:randomUUID(),status:'pending',expires_at:'2026-12-05T15:05:00Z'});tables[table].push(inserted);return this;},
   update(value){updates=value;return this;},
   result(){let rows=inserted?[inserted]:tables[table].filter(r=>filters.every(f=>f(r)));if(updates)for(const row of rows)Object.assign(row,updates);const count=rows.length;for(const{k,ascending}of orders.toReversed())rows=rows.toSorted((a,b)=>String(a[k]).localeCompare(String(b[k]))*(ascending?1:-1));return{data:options.head?null:structuredClone(rows.slice(start,end)),count,error:null};},
   async maybeSingle(){const r=this.result();return{data:r.data[0]??null,error:r.data.length>1?{message:'multiple'}:null};},async single(){return this.maybeSingle();},then(resolve,reject){return Promise.resolve(this.result()).then(resolve,reject);}};return q;}};
 t.after(()=>delete globalThis.__serviceToolsDb);let message=0;
 return{ids,tables,calls,ask:extra=>runService(serviceRequestSchema.parse({instance:'test',participant:'5511999990001@s.whatsapp.net',messageId:'message-'+(++message),action:'identity',scope:'admin',...extra}))};
}
test('contagem real do conjunto e busca por e-mail com metacaracteres literais',async t=>{
 const f=fixture(t);assert.equal((await f.ask({action:'customer_count'})).count,4);
 const response=await f.ask({action:'customers',query:'edilene@example.com'});assert.equal(response.count,1);assert.match(response.text,/Edilene/);
 f.tables.customers[2].email='a_b@example.com';f.tables.customers[3].email='axb@example.com';assert.equal((await f.ask({action:'customers',query:'a_b@example.com'})).count,1);
 assert.equal((await f.ask({action:'customers',query:'nome inexistente'})).count,0);
 assert.equal(f.calls.filter(c=>c.table==='customers'&&c.options.head).length,1);
 const unsupported=await f.ask({action:'customer_count',from:'2026-12-01'});assert.match(unsupported.text,/Filtros por período/);assert.equal(unsupported.count,undefined);
});
test('bloqueio pertence ao cliente selecionado e remetente comum só vê a própria situação',async t=>{
 const f=fixture(t);const response=await f.ask({action:'customer_status',query:'Carlos'});assert.match(response.text,/Carlos/);assert.match(response.text,/bloqueio por advertências: sim/);assert.match(response.text,/Advertências: 3/);assert.match(response.text,/Prazo de pagamento expirado/);
 const own=await f.ask({action:'customer_status',scope:'self',participant:'5511977776666@s.whatsapp.net',query:'Carlos',fields:{targetId:f.ids.carlos}});assert.match(own.text,/Maria/);assert.match(own.text,/bloqueio por advertências: não/);assert.doesNotMatch(own.text,/Carlos|Prazo de pagamento/);
 await assert.rejects(f.ask({action:'customer_count',participant:'5511977776666@s.whatsapp.net'}),/administrativa/);
});
test('consulta de lote respeita dono, usa código atual e mantém notas internas exclusivas da equipe',async t=>{
 const f=fixture(t);const paid=await f.ask({action:'lot_details',query:'3714e5a6'});assert.match(paid.text,/Situação atual: pago/);
 const cancelled=await f.ask({action:'lot_details',query:'919E743A'});assert.match(cancelled.text,/Não há motivo estruturado/);assert.doesNotMatch(cancelled.text,/falta de pagamento/);
 const admin=await f.ask({action:'lot_details',query:'AAAABBBB'});assert.match(admin.text,/registro de expiração/);assert.match(admin.text,/confidencial/);assert.doesNotMatch(admin.historyText,/confidencial/);
 const own=await f.ask({action:'lot_details',scope:'self',participant:'5511988887777@s.whatsapp.net',query:'AAAABBBB'});assert.match(own.text,/expiração/);assert.doesNotMatch(own.text,/confidencial/);
 const other=await f.ask({action:'lot_details',scope:'self',participant:'5511977776666@s.whatsapp.net',query:'AAAABBBB'});assert.match(other.text,/Não encontrei/);assert.doesNotMatch(other.text,/Carlos lot/);
});
test('coleta pergunta um campo, resolve o e-mail e só prepara a escrita com dados completos',async t=>{
 const f=fixture(t);let response=await f.ask({action:'prepare',kind:'create_lot',fields:{}});assert.equal(response.nextField,'customer');assert.equal(f.tables.agent_service_operations.length,0);
 response=await f.ask({action:'prepare',kind:'create_lot',fields:{customerEmail:'edilene@example.com'}});assert.equal(response.nextField,'title');assert.equal(response.resolvedFields.customerId,f.ids.edilene);
 const fields={customerId:f.ids.edilene,title:'Davies',amountCents:4500,auctionDate:'2026-12-05'};response=await f.ask({action:'prepare',kind:'create_lot',fields});assert.equal(response.nextField,'mediaId');
 response=await f.ask({action:'prepare',kind:'create_lot',fields,mediaId:f.ids.photo});assert.ok(response.operationId);assert.ok(response.token);assert.equal(f.tables.agent_service_operations.length,1);assert.equal(f.tables.agent_service_operations[0].payload.customerId,f.ids.edilene);
 await assert.rejects(f.ask({action:'prepare',kind:'create_lot',fields:{...fields,amountCents:0},mediaId:f.ids.photo}));assert.equal(f.tables.agent_service_operations.length,1);
});
test('cancelar conversa não afirma desfazer operação já executada no banco',async t=>{
 const f=fixture(t);const token='confirmation-token',hash=createHash('sha256').update(token).digest('hex');
 const executed={id:randomUUID(),phone:'5511999990001',profile_id:f.ids.daniel,token_hash:hash,status:'executed'};f.tables.agent_service_operations.push(executed);
 const response=await f.ask({action:'cancel_operation',operationId:executed.id,token});assert.equal(response.executed,true);assert.match(response.text,/já foi executada/);assert.equal(executed.status,'executed');
 const pending={...executed,id:randomUUID(),status:'pending'};f.tables.agent_service_operations.push(pending);await f.ask({action:'cancel_operation',operationId:pending.id,token});assert.equal(pending.status,'cancelled');
});
