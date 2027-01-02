import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {envelopeGrantFixture} from './helpers/envelope-grant-fixture.mjs';

test('Ano Novo reserva, libera e entrega duas cópias para o mesmo comprador',async t=>{
 const db=await envelopeGrantFixture();
 t.after(()=>db.close());
 await db.exec('alter table envelope_catalog add column card_back_image text, add column pilot_only boolean default false;');
 await db.exec(fs.readFileSync('supabase/migrations/20261226184708_ano_novo_stock.sql','utf8'));
 const one=async sql=>(await db.query(sql)).rows[0];
 const buy=async n=>one(`insert into envelope_orders(customer_id,request_key,kind,catalog_id,quantity,snapshot,amount_cents,fee_percent,shipping_date)
 select 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',gen_random_uuid(),'pack',id,${n},to_jsonb(c),price_cents*${n},1,current_date from envelope_catalog c where id='ano-novo' returning id,amount_cents`);
 const remaining=async()=>Number((await one('select count(*) n from envelope_new_year_stock where order_id is null')).n);

 await db.exec("alter table envelope_orders add column if not exists freight_cents int default 0");
 await db.exec(fs.readFileSync('supabase/migrations/20270102170432_new_year_physical_copies.sql','utf8'));
 await db.exec("delete from envelope_new_year_stock where code<>'ALG12'; insert into envelope_new_year_stock(finish,code,title,copy_no) select finish,code,title,2 from envelope_new_year_stock");
 assert.equal(await remaining(),2);
 const first=await buy(1);assert.equal(await remaining(),1);
 const second=await buy(1);assert.equal(await remaining(),0);
 await assert.rejects(buy(1),/Estoque insuficiente/);
 await db.exec("update envelope_orders set status='expired' where id='"+first.id+"'");
 assert.equal(await remaining(),1);
 await db.exec("update envelope_orders set status='cancelled' where id='"+second.id+"'");
 await buy(2);assert.equal(await remaining(),0);
 await db.exec("update envelope_orders set status='paid',paid_at=now() where status='creating'; insert into envelope_units(order_id,customer_id,sequence) select id,customer_id,x from envelope_orders cross join generate_series(1,2)x where status='paid'; select public.open_envelope_unit(customer_id,id,0,0) from envelope_units; select public.open_envelope_unit(customer_id,id,0,0) from envelope_units;");
 assert.deepEqual(await one("select count(*)::int n,count(distinct player)::int players,count(distinct logistics_id)::int shipments from envelope_units where opened_at is not null"),{n:2,players:1,shipments:2});
});
