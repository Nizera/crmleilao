import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
function load(path){
 const exports={};
 runInNewContext(ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports});
 return exports;
}
const {buildAlbum,openingStatuses}=load("src/lib/envelope-album.ts");
test("Abertura em lote segue ordem da revelação, mesmo horário e tentativas repetidas",()=>{
 const item={edition:"estrelas",player:"Luka Modrić",rarity:"Lilás",openedAt:"2026-12-23T19:00:00Z"};
 const history=[{...item,id:"a"},{...item,id:"b"},{...item,id:"c",player:"Luka Modric",openedAt:"2026-12-23T20:00:00Z"}];
 for(let i=0;i<2;i++){
   const labels=openingStatuses(history,["b","a","c"]);
   assert.equal(labels.get("b"),"new");
   assert.equal(labels.get("a"),"duplicate");
   assert.equal(labels.get("c"),"duplicate");
 }
});
test("Apenas a mesma edição, jogador e raridade contam como repetição",()=>{
 const x={id:"x",edition:"natal",player:"Lionel Messi",rarity:"Prata",openedAt:"2026-12-23T18:00:00Z"};
 const history=[x,{...x,id:"y",edition:"lendas"},{...x,id:"z",rarity:"Bronze"},{...x,id:"w",player:"Cristiano Ronaldo"}];
 const labels=openingStatuses(history,["x","y","z","w"]);
 assert.deepEqual([...labels.values()],["new","new","new","new"]);
 assert.equal(openingStatuses(history,["x"]).get("x"),"new");
});
test("Receber em troca não completa o álbum nem impede a primeira descoberta",async()=>{
 const exports={};
 const rows=[];
 const query={range:()=>({data:rows})};
 for(const method of ["select","eq","gt","is","not","order","in"])query[method]=()=>query;
 const db={from:t=>t==="envelope_catalog"?{select:()=>({order:()=>({data:[{id:"lendas",active:true,players:["Messi"],chances:[100,0,0,0]}]})})}:query};
 const mocks={react:{cache:f=>f},"./dal":{requireCustomer:()=>({customer:{id:"me"}})},
   "./supabase/admin":{createAdminClient:()=>db},"./envelope-access-server":{getEnvelopeAccess:()=>({allowed:true}),canUseEnvelopeSimulation:()=>false},
   "./envelope-album":{buildAlbum},"./club-trades-server":{tradeRoutes:()=>[{incoming:{edition:"lendas",player:"Messi",rarity:"Lilás"}}]}};
 runInNewContext(ts.transpileModule(readFileSync("src/lib/envelope-album-server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:n=>mocks[n]});
 assert.equal((await exports.myAlbums())[0].complete,false);
 rows.push({id:"1",opened_at:"2026-12-23T19:00:00Z",order:{catalog_id:"lendas"},player:"Messi",rarity:"Lilás"});
 assert.equal(openingStatuses(await exports.albumOpenings("me"),["1"]).get("1"),"new");
 assert.equal((await exports.myAlbums())[0].complete,true);
 rows[0].issue={cancelled_at:"2026-12-24"};
 assert.equal((await exports.myAlbums())[0].complete,false);
});
const {packs}=load("src/lib/envelope-demo.ts");
test("Edições independentes, variantes, repetidas e medalha",()=>{
 for(const [id,total] of Object.entries({lendas:28,estrelas:28,desafiante:24,natal:80})){
   const e={id,...packs[id]};
   const all=buildAlbum(e,[]).cards.map(c=>({...c,edition:id}));
   assert.equal(all.length,total);
   const partial=buildAlbum(e,[...all.slice(1),all[1],{...all[0],edition:"outra"}]);
   assert.equal(partial.owned,total-1);
   assert.equal(partial.extras,1);
   assert.equal(partial.complete,false);
   assert.equal(partial.cards[0].count,0);
   assert.equal(buildAlbum(e,all).complete,true);
 }
});
test("Acentos históricos e raridade fora do catálogo",()=>{
 const e={id:"e",players:["Luka Modrić"],chances:[100,0,0,0]};
 const a=buildAlbum(e,[{edition:"e",player:"Luka Modric",rarity:"Lilás"}]);
 assert.equal(a.cards.length,1);assert.equal(a.complete,true);
 assert.equal(buildAlbum({...e,players:[]},[]).complete,false);
});

test("álbum oficial reúne histórico paginado e compras novas somente após abertura, por titular",async()=>{
 const edition={id:"lendas",active:true,players:["Messi","Ronaldo"],chances:[100,0,0,0]};
 const opening={customer_id:"a",order:{customer_id:"a",catalog_id:"lendas",kind:"pack",status:"paid",amount_cents:5000,refunded_cents:0,paid_at:"2025-01-01",admin_grant_batch:null,grant_logistics_id:null},
   opened_at:"2025-01-01",player:"Messi",rarity:"Lilás"};
 const purchase={...opening,id:"nova",opened_at:null,player:null,rarity:null};
 const other={...opening,id:"outra",customer_id:"b",player:"Ronaldo",order:{...opening.order,customer_id:"b"}};
 const rows=[...Array.from({length:500},(_,i)=>({...opening,id:String(i)})),purchase,other,
   {...other,id:"titular divergente",customer_id:"a"},
   ...[{amount_cents:0},{admin_grant_batch:"gift"},{grant_logistics_id:"prize"},{refunded_cents:5000},{paid_at:null}].map((order,i)=>({...opening,id:"excluded-"+i,player:"Ronaldo",order:{...opening.order,...order}})),
   {...opening,id:"pendente",player:"Ronaldo",order:{...opening.order,status:"pending"}}];
 function from(table){
   if(table==="envelope_catalog")return {select:()=>({order:()=>({data:[edition]})})};
   assert.equal(table,"envelope_units");
   let filtered=rows;
   return {
     select(){return this;},order(){return this;},
     eq(field,value){filtered=filtered.filter(row=>field.split(".").reduce((v,k)=>v[k],row)===value);return this;},
     is(field,value){return this.eq(field,value);},
     gt(field,value){filtered=filtered.filter(row=>field.split(".").reduce((v,k)=>v[k],row)>value);return this;},
     not(field,op,value){assert.equal(op,"is");filtered=filtered.filter(row=>field.split(".").reduce((v,k)=>v[k],row)!==value);return this;},
     range(start,end){return {data:filtered.slice(start,end+1)};}
   };
 }
 let owner="a";
 const mocks={react:{cache:f=>f},"./dal":{requireCustomer:()=>({customer:{id:owner}})},
   "./supabase/admin":{createAdminClient:()=>({from})},"./envelope-access-server":{getEnvelopeAccess:()=>({allowed:true}),canUseEnvelopeSimulation:()=>false},
   "./envelope-album":{buildAlbum}};
 const exports={};
 runInNewContext(ts.transpileModule(readFileSync("src/lib/envelope-album-server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:n=>mocks[n]});
 const counts=async()=>Array.from((await exports.myAlbums())[0].cards,c=>c.count);
 assert.deepEqual(await counts(),[500,0]);
 Object.assign(purchase,{opened_at:"2026-12-23",player:"Ronaldo",rarity:"Lilás"});
 assert.deepEqual(await counts(),[500,1]);
 assert.equal((await exports.myAlbums())[0].complete,true);
 owner="b";
 assert.deepEqual(await counts(),[0,1]);
});
