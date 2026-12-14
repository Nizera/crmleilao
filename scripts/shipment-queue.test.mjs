import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
test('fila respeita data prevista, vínculos de outra saída e não bloqueia por pendências de outra data',async()=>{
 const day='2026-11-03',customer={id:'c',name:'Exemplo',phone_e164:'+5511000000000'};
 const lot=(id,status,date,value)=>({id,code:id,title:id,status,shipping_date:date,auction_date:date,arremate_value:value,customer_id:'c',customers:customer});
 const tables={lots:[lot('paid','paid',day,30),lot('due','pending_payment',day,10),lot('old','pending_payment','2026-10-27',50),lot('foreign','paid',day,20),lot('sent','shipped',day,40)],store_orders:[],logistics_pending:[],charges:[],external_prize_freight_releases:[],shipment_lots:[{lot_id:'paid',shipment_id:'s'},{lot_id:'foreign',shipment_id:'other'}],shipments:[{id:'s',status:'released',batch_date:day,tracking_code:'AA123456789BR',code:'E1'},{id:'other',status:'released',batch_date:'2026-10-27',code:'E2'}]};
 const pages={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/shipment-queue-pages.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:pages});
 function query(name){let rows=[...(tables[name]??[])];const q={select:()=>q,order:()=>q,range:(from,to)=>{rows=rows.slice(from,to+1);return q;},limit:n=>{rows=rows.slice(0,n);return q;},eq:(k,v)=>{rows=rows.filter(r=>r[k]===v);return q;},neq:(k,v)=>{rows=rows.filter(r=>r[k]!==v);return q;},is:(k,v)=>{rows=rows.filter(r=>(r[k]??null)===v);return q;},in:(k,v)=>{rows=rows.filter(r=>v.includes(r[k]));return q;},gte:(k,v)=>{rows=rows.filter(r=>r[k]>=v);return q;},lte:(k,v)=>{rows=rows.filter(r=>r[k]<=v);return q;},then:(resolve,reject)=>Promise.resolve({data:rows,error:null}).then(resolve,reject)};return q;}
 let envelopeRpcFails=false;let freightStatus='paid';
 const db={from:query,rpc:async(name)=>name==='envelope_shipping_queue_states'&&envelopeRpcFails?{data:null,error:{message:'fetch failed'}}:{data:[{customer_id:'c',status:freightStatus,quote:{status:freightStatus}}],error:null}};const exports={};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/shipments-server.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,Date,console,setTimeout,require:n=>({'@/lib/shipment-queue-pages':pages,'@/lib/shipment-readiness':{recipientIssues:()=>[]},'@/lib/supabase/admin':{createAdminClient:()=>db},'@/lib/freight':{freightPeriodForDate:()=>day,freightPeriodForShippingDate:()=>'2026-10-27'},'@/lib/dates':{spToday:()=>day},'@/lib/lots':{nextShippingDate:()=>day},'@/lib/charges':{isChargeActive:()=>false}}[n]??{})});
 const result=await exports.listShipmentQueue({periodFrom:day,periodTo:day,q:'AA123456789BR'});
 assert.equal(result.rows.length,1);const row=result.rows[0];assert.deepEqual(Array.from(row.lots,l=>l.id),['paid','due']);assert.equal(row.unpaidTotal,10);assert.equal(row.blockingUnpaidTotal,10);assert.equal(row.paidTotal,30);assert.equal(row.pendingShipment.code,'E1');
 assert.equal(row.blockingUnpaidCount,1);
 tables.charges.push({id:'future',customer_id:'c',status:'pending',freight_amount:20,freight_period:'2026-11-10',expires_at:'2020-01-01'});
 assert.equal((await exports.listShipmentQueue({periodFrom:day,periodTo:day})).rows[0].hasActiveCharge,false);
 tables.charges.push({id:'current',customer_id:'c',status:'pending',freight_amount:20,freight_period:'2026-10-27',expires_at:'2020-01-01'});
 assert.equal((await exports.listShipmentQueue({periodFrom:day,periodTo:day})).rows[0].hasActiveCharge,true);
 assert.equal((await exports.listShipmentQueue({periodFrom:day,periodTo:day,q:'inexistente'})).rows.length,0);
 // Existing zero-value lots need no external release. A later paid auction lot removes exemption.
 tables.lots=[lot('zero','paid',day,0)];tables.shipment_lots=[];tables.shipments=[];tables.charges=[];freightStatus='none';
 assert.equal((await exports.listShipmentQueue({periodFrom:day,periodTo:day})).rows[0].companyFreight,true);
 // Obrigação real de frete (due/awaiting/paid) nunca é "empresa": botão pago por fora habilita e readiness bloqueia até pagar/liberar.
 for(const status of ['due','awaiting','paid']){freightStatus=status;const r=(await exports.listShipmentQueue({periodFrom:day,periodTo:day})).rows[0];assert.equal(r.companyFreight,false,status);assert.equal(r.freightStatus,status);}
 freightStatus='none';
 tables.lots.push(lot('new-auction','paid',day,50));
 assert.equal((await exports.listShipmentQueue({periodFrom:day,periodTo:day})).rows[0].companyFreight,false);
 // Falha transitória ao conferir o frete dos pacotinhos não derruba a fila.
 tables.logistics_pending=[{id:'env1',customer_id:'c',shipping_date:day,source_kind:'envelope',cancelled_at:null,shipment_id:null,customers:customer}];
 envelopeRpcFails=true;
 const resilient=await exports.listShipmentQueue({periodFrom:day,periodTo:day});
 assert.equal(resilient.rows.length,1);
 assert.equal(resilient.rows[0].customerId,'c');
});
