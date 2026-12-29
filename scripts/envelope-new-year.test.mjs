import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {envelopeGrantFixture} from './helpers/envelope-grant-fixture.mjs';

test('Ano Novo reserva, libera e entrega 320 combinações únicas sem reposição',async t=>{
 const db=await envelopeGrantFixture();
 t.after(()=>db.close());
 await db.exec('alter table envelope_catalog add column card_back_image text, add column pilot_only boolean default false;');
 await db.exec(fs.readFileSync('supabase/migrations/20261226184708_ano_novo_stock.sql','utf8'));
 const one=async sql=>(await db.query(sql)).rows[0];
 const buy=async n=>one(`insert into envelope_orders(customer_id,request_key,kind,catalog_id,quantity,snapshot,amount_cents,fee_percent,shipping_date)
 select 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',gen_random_uuid(),'pack',id,${n},to_jsonb(c),price_cents*${n},1,current_date from envelope_catalog c where id='ano-novo' returning id,amount_cents`);
 const remaining=async()=>Number((await one('select count(*) n from envelope_new_year_stock where order_id is null')).n);
 assert.equal(await remaining(),320);
 const sets=await db.query("select finish,left(code,3) team,count(*)::int cards from envelope_new_year_stock group by 1,2");
 assert.equal(sets.rows.length,16);
 for(const {finish,team,cards} of sets.rows){
  assert.equal(cards,20);
  assert.ok((finish==='Prizm'?'PAR TUR ECU MEX BIH SCO CZE TUN':'JPN SWE COD ALG BIH IRQ TUN AUS').split(' ').includes(team));
 }
 for (const [quantity,total] of [[1,3500],[3,10500],[4,12000],[5,15500],[8,24000],[10,31000]]){
  const order=await buy(quantity);
  assert.equal(order.amount_cents,total);
  await db.exec(`update envelope_orders set status='cancelled' where id='${order.id}'`);
 }
 const first=await buy(7);assert.equal(await remaining(),313);
 await db.exec(`update envelope_orders set status='pending' where id='${first.id}'`);
 assert.equal(await remaining(),313);
 await db.exec(`update envelope_orders set status='expired' where id='${first.id}'`);
 assert.equal(await remaining(),320);
 for(let i=0;i<32;i++)await buy(10);
 assert.equal(await remaining(),0);
 await assert.rejects(buy(1),/Estoque insuficiente/);
 await assert.rejects(db.exec(`update envelope_orders set status='paid' where id='${first.id}'`),/Estoque insuficiente/);
 await db.exec(`update envelope_orders set status='review' where id='${first.id}'`);
 assert.equal(await remaining(),0);
 await db.exec(`update envelope_orders set status='paid',paid_at=now() where status='creating';
 insert into envelope_units(order_id,customer_id,sequence) select id,customer_id,x from envelope_orders cross join generate_series(1,10)x where status='paid';
 select public.open_envelope_unit(customer_id,id,0,0) from envelope_units;
 select public.open_envelope_unit(customer_id,id,999999,999999) from envelope_units;`);
 const stats=await one(`select count(distinct(player,rarity))::int n,count(distinct logistics_id)::int shipments,count(*) filter(where rarity='Prizm')::int p from envelope_units where opened_at is not null`);
 assert.deepEqual(stats,{n:320,shipments:320,p:160});
});


test('Medalha de participante sem abertura, apenas na conta com compra paga', async()=>{
 const {default:ts}=await import('typescript');
 const {runInNewContext}=await import('node:vm');
 const order={customer_id:'a',catalog_id:'ano-novo',kind:'pack',status:'paid',paid_at:'2026-12-28',amount_cents:3500,refunded_cents:0,admin_grant_batch:null,grant_logistics_id:null};
 let orders=[order];
 function from(table){
  assert.equal(table,'envelope_orders');
  let rows=orders;
  return {select(){return this},eq(k,v){rows=rows.filter(o=>o[k]===v);return this},is(k,v){return this.eq(k,v)},
   not(k,op,v){assert.equal(op,'is');rows=rows.filter(o=>o[k]!==v);return this},
   gt(k,v){rows=rows.filter(o=>o[k]>v);return this},limit(n){return {data:rows.slice(0,n)}}};
 }
 const exports={};
 const mocks={react:{cache:f=>f},'./supabase/admin':{createAdminClient:()=>({from})}};
 runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/envelope-album-server.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:n=>mocks[n]});
 assert.equal((await exports.participationMedal('a')).name,'Virada 2027');
 assert.equal(await exports.participationMedal('b'),null);
 for (const change of [{status:'pending'},{catalog_id:'natal'},{paid_at:null},{admin_grant_batch:'gift'},{refunded_cents:3500},{amount_cents:0}]){
  orders=[{...order,...change}];
  assert.equal(await exports.participationMedal('a'),null);
 }
});
