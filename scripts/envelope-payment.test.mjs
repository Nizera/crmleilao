import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const code = file => ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function setup() {
  const mp={};vm.runInNewContext(code('src/lib/mercadopago.ts'),{exports:mp,require:()=>({}),process:{env:{}},AbortSignal,console});
  const envelopes={};vm.runInNewContext(code('src/lib/envelopes.ts'),{exports:envelopes,require:()=>({}),console});
  const created=new Date();
  const order={id:'o',customer_id:'c',kind:'freight',code:'PAC-ONE',amount_cents:2000,freight_cents:2000,shipping_date:'2026-12-15',status:'creating',external_reference:'pack_stable',mp_order_id:null,created_at:created.toISOString(),reservation_expires_at:new Date(created.getTime()+10*60000).toISOString()};
  const patches=[],settlements=[],calls=[],cancels=[];let claim=true,remote=null,credit=false;
  const db={rpc:async(name,args)=>{
    if(name==='claim_envelope_pix')return {data:claim,error:null};
    if(name==='envelope_deferred_freight_credit')return {data:credit,error:null};
    settlements.push({name,args});return {error:null};
  },from(table){let patch;const q={select(){return q},eq(){return q},or(){return q},is(){return q},in(){return q},update(value){patch=value;return q},single:async()=>({data:table==='customers'?{name:'Cliente Teste',email:'test@example.invalid',cpf_cnpj:null}:{...order},error:null}),then(resolve){patches.push(patch);Object.assign(order,patch);return Promise.resolve({error:null}).then(resolve)}};return q;}};
  const provider={...mp,
    createPixOrder:async(input,options)=>{calls.push({input,options});return {amount:20,orderId:'ORD_ONE',qrCode:'qr',qrCodeBase64:null,ticketUrl:null,dateOfExpiration:new Date(Date.now()+30*60000).toISOString()}},
    getOrder:async()=>typeof remote==='function'?remote():remote,
    cancelPixOrder:async id=>{cancels.push(id);return true}};
  const service={};vm.runInNewContext(code('src/lib/envelopes-server.ts'),{exports:service,require:n=>({'@/lib/mercadopago':provider,'@/lib/supabase/admin':{createAdminClient:()=>db},'@/lib/envelopes':envelopes}[n]??{}),AbortSignal,Date,console});
  return {service,order,calls,patches,settlements,cancels,provider,setClaim:v=>claim=v,setRemote:v=>remote=v,setCredit:v=>credit=v};
}
const openRemote={id:'ORD_ONE',externalReference:'pack_stable',amount:20,status:'action_required',statusDetail:'waiting_payment',dateApproved:null,raw:{transactions:{payments:[{payment_method:{qr_code:'qr'}}]}}};
test('frete usa exatamente R$20, referência idempotente e preserva pagamento aprovado',async()=>{
 const s=setup();const o=await s.service.ensureEnvelopePix(s.order);
 assert.equal(s.calls.length,1);assert.equal(s.calls[0].input.amount,20);assert.equal(s.calls[0].input.externalReference,'pack_stable');assert.equal(s.calls[0].options.waitForQr,false);assert.equal(o.mp_order_id,'ORD_ONE');
 // QR no provedor com validade minima de 30min; prazo local de 10min.
 assert.equal(s.calls[0].options.expirationMinutes,30);
 assert.equal(o.expires_at,s.order.reservation_expires_at);
 await s.service.ensureEnvelopePix(o);assert.equal(s.calls.length,1);
 await s.service.ensureEnvelopePix({...o,status:'paid'});assert.equal(s.calls.length,1);
});
test('criação concorrente do Pix aguarda a reserva e nunca chama o provedor duas vezes',async()=>{
 const s=setup();s.setClaim(false);await s.service.ensureEnvelopePix(s.order);assert.equal(s.calls.length,0);
});
test('pedido vencido sem Pix expira localmente sem gerar QR novo',async()=>{
 const s=setup();s.order.reservation_expires_at=new Date(Date.now()-1000).toISOString();
 const o=await s.service.ensureEnvelopePix(s.order);
 assert.equal(s.calls.length,0);assert.equal(o.status,'expired');
});
test('Pix vencido em 10 minutos é cancelado no provedor e liquidado como expirado',async()=>{
 const s=setup();let gets=0;
 s.setRemote(()=>++gets===1?openRemote:{...openRemote,status:'canceled',statusDetail:'expired'});
 const o={...s.order,status:'pending',mp_order_id:'ORD_ONE',reservation_expires_at:new Date(Date.now()-1000).toISOString()};
 await s.service.syncEnvelopeOrder(o);
 assert.deepEqual(s.cancels,['ORD_ONE']);
 assert.equal(s.settlements.at(-1).args.p_status,'expired');
});
test('frete já coberto por crédito adiado cancela o Pix pendente sem cobrar de novo',async()=>{
 const s=setup();s.setCredit(true);let gets=0;
 s.setRemote(()=>++gets===1?openRemote:{...openRemote,status:'canceled',statusDetail:''});
 const o={...s.order,status:'pending',mp_order_id:'ORD_ONE'};
 await s.service.syncEnvelopeOrder(o);
 assert.deepEqual(s.cancels,['ORD_ONE']);
 assert.equal(s.settlements.at(-1).args.p_status,'cancelled');
});
test('pagamento concluído nunca é cancelado pelo prazo nem pelo crédito',async()=>{
 const s=setup();s.setCredit(true);
 s.setRemote({...openRemote,status:'processed',statusDetail:'accredited',dateApproved:new Date().toISOString()});
 const o={...s.order,status:'pending',mp_order_id:'ORD_ONE',reservation_expires_at:new Date(Date.now()-1000).toISOString()};
 await s.service.syncEnvelopeOrder(o);
 assert.equal(s.cancels.length,0);
 assert.equal(s.settlements.at(-1).args.p_status,'paid');
});
test('cancelamento não confirmado não libera o pedido',async()=>{
 const s=setup();s.setRemote(openRemote);
 const o={...s.order,status:'pending',mp_order_id:'ORD_ONE',reservation_expires_at:new Date(Date.now()-1000).toISOString()};
 await assert.rejects(s.service.syncEnvelopeOrder(o),/Cancelamento ainda não confirmado/);
 assert.equal(s.settlements.length,0);
});
test('consulta recusa referência ou valor divergentes sem liquidar o pedido',async()=>{
 const s=setup();const o={...s.order,mp_order_id:'ORD_ONE'};
 for(const remote of [{id:'ORD_ONE',externalReference:'pack_other',amount:20},{id:'ORD_ONE',externalReference:'pack_stable',amount:0.01}]){
  s.setRemote(remote);await assert.rejects(s.service.syncEnvelopeOrder(o),/divergente/);assert.equal(s.settlements.length,0);
 }
});
test('webhook distingue pagamento, expiração, estorno e revisão parcial',async()=>{
 const s=setup();
 for(const [status,statusDetail,expected] of [['processed','accredited','paid'],['expired','','expired'],['canceled','','cancelled'],['failed','rejected','failed'],['refunded','','refunded'],['processed','partially_refunded','review']]){
  await s.service.settleEnvelopePayment({id:'ORD_ONE',externalReference:'pack_stable',amount:20,status,statusDetail,dateApproved:null});
  assert.equal(s.settlements.at(-1).args.p_status,expected);
 }
 const n=s.settlements.length;await s.service.settleEnvelopePayment({externalReference:'shop_other',status:'processed'});assert.equal(s.settlements.length,n);
});
