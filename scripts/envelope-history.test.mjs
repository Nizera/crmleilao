import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
const compile=path=>ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function server(pilot=false,publicNatal=false) {
  const calls=[];
  const db={rpc:async(name,args)=>{if(name==="envelope_catalog_customer_access"){calls.push({rpc:name,args});return {data:pilot||publicNatal,error:null}}return {data:{status:"due"},error:null}},from(table){
    let offset=0,end=0,head=false,ready=false;
    const q={
      select(fields,opts){head=!!opts?.head;return q},
      eq(){return q},gt(){return q},not(){return q},or(){return q},
      is(key){if(key==="opened_at")ready=true;return q},
      order(){return q},limit(){return q},range(a,b){offset=a;end=b;return q},
      single:async()=>({data:table==="envelope_settings"?{enabled:true}:[],error:null}),
      then(resolve) {
        calls.push({table,offset,end,ready});
        const total=table==="envelope_orders"?45:table==="logistics_pending"?1:ready?3:50;
        const data=table==="envelope_catalog"?[{id:"lendas",pilot_only:false},{id:"natal",pilot_only:!publicNatal}]:head?null:Array.from({length:Math.min(total-offset,end-offset+1)},(_,i)=>({id:String(offset+i),opened_at:ready?null:"2026-12-01"}));
        return Promise.resolve({data,count:total,error:null}).then(resolve);
      },
    };return q;
  }};
  const collections={};vm.runInNewContext(compile("src/lib/envelope-collections.ts"),{exports:collections});
  const exports={};vm.runInNewContext(compile("src/lib/envelopes-server.ts"),{exports,require:n=>({
    "@/lib/envelope-collections":collections,
    "@/lib/supabase/admin":{createAdminClient:()=>db},
    "@/lib/envelope-access-server":{requireEnvelopeAccess:async()=>({sales_enabled:true}),canUseEnvelopeSimulation:async()=>pilot},
    "@/lib/lots":{nextShippingDate:()=>"2026-12-15",shippingDateForReceivedDate:()=>"2026-12-15"},"@/lib/dates":{spToday:()=>""},
  }[n]??{}),Date,AbortSignal});
  return {exports,calls};
}
test("histórico inicial limitado e próxima página sem perder unidades para abrir",async()=>{
 const {exports:s,calls}=server();const panel=await s.loadEnvelopePanel("owner");
 assert.equal(panel.orders.length,20);assert.equal(panel.ordersTotal,45);
 assert.equal(panel.collectionTotal,50);assert.equal(panel.units.length,27);
 const page=await s.loadEnvelopeCollectionPage("owner",24);
 assert.equal(page.items[0].id,"24");assert.equal(page.items.length,24);
 assert.ok(calls.some(c=>c.ready&&c.end===499));
 assert.equal(calls.filter(c=>c.table==="envelope_orders").length,1);
});
test("mesclar resultado repetido mantém uma única unidade e preserva histórico carregado",()=>{
 const ex={};vm.runInNewContext(compile("src/lib/envelopes.ts"),{exports:ex});
 const current=[{id:"a",opened_at:null},{id:"b",opened_at:"old"}];
 const opened=[{id:"a",opened_at:"now"}];
 const once=ex.mergeEnvelopeUnits(current,opened), twice=ex.mergeEnvelopeUnits(once,opened);
 assert.equal(twice.length,2);assert.equal(twice[0].opened_at,"now");assert.equal(twice[1].id,"b");
});

test("Natal aparece somente para piloto; os demais pacotes seguem disponíveis",async()=>{
 const ordinary=server(false).exports, pilot=server(true).exports;
 const regularPanel=await ordinary.loadEnvelopePanel("regular");assert.deepEqual(Array.from(regularPanel.catalog,p=>p.id),["lendas"]);
 const adminPanel=await pilot.loadEnvelopePanel("authorized");assert.deepEqual(Array.from(adminPanel.catalog,p=>p.id),["lendas","natal"]);
 await assert.rejects(()=>ordinary.loadEnvelopeCollectionPage("regular",0,"","natal"),/contas autorizadas/);
});


test("public Natal supports collection filter for a real customer without simulation access",async()=>{
 const {exports:s,calls}=server(false,true);
 const panel=await s.loadEnvelopePanel("real-customer");assert.deepEqual(Array.from(panel.catalog,p=>p.id),["lendas","natal"]);
 const collection=await s.loadEnvelopeCollectionPage("real-customer",0,"","natal");assert.equal(collection.items.length,24);
 assert.ok(calls.some(c=>c.rpc==="envelope_catalog_customer_access"&&c.args.p_customer==="real-customer"&&c.args.p_catalog==="natal"));
});
