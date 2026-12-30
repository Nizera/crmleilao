import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import assert from 'node:assert/strict'
import {rafflePriceQuote,validateRafflePriceTiers} from '../src/lib/raffle-pricing.ts'
const db=new PGlite()
const q=async(sql,args=[])=> (await db.query(sql,args)).rows
await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
create function current_customer_id() returns uuid language sql as $$select auth.uid()$$;
create function has_staff_write() returns boolean language sql as $$select true$$;
create table customers(id uuid primary key,email text);
insert into customers values(auth.uid(),'local@example.invalid');
create table raffle_settings(id bool,purchases_enabled bool);
insert into raffle_settings values(true,true);
create table loyalty_settings(id bool,active bool);
insert into loyalty_settings values(true,true);
create table raffle_campaigns(id uuid primary key default gen_random_uuid(),title text,status text default 'open',archived_at timestamp,unit_price numeric,price_tiers jsonb,total_numbers int,min_quantity int default 1,max_quantity int,selection_mode text default 'both');
create table raffle_orders(id uuid primary key default gen_random_uuid(),campaign_id uuid,customer_id uuid,request_key uuid,code text default left(gen_random_uuid()::text,8),amount numeric check(amount>0),numbers int[],status text,paid_at timestamptz,mp_order_id text,price_tier_min int,unique(customer_id,request_key));
create table raffle_allocations(campaign_id uuid,number int,order_id uuid,primary key(campaign_id,number));
create table raffle_prizes(id uuid,campaign_id uuid,kind text,number int);
create table raffle_awards(order_id uuid);
create table raffle_events(campaign_id uuid,actor uuid,action text);
create table loyalty_ledger(customer_id uuid,points numeric,kind text,raffle_order_id uuid,note text,lot_id uuid,redemption_id uuid,store_order_id uuid,voucher_id uuid,unique(raffle_order_id,kind),constraint loyalty_ledger_source_check check(true));
create function get_customer_loyalty_balance(uuid default null) returns numeric language sql as $$select coalesce(sum(points),0) from public.loyalty_ledger where customer_id=auth.uid()$$;
create function save_raffle_campaign_with_promotions(jsonb,jsonb) returns uuid language sql as $$
 insert into public.raffle_campaigns(title,total_numbers,max_quantity,unit_price,price_tiers) values($1->>'title',($1->>'total_numbers')::int,($1->>'max_quantity')::int,($1->>'unit_price')::numeric,$2) returning id$$;
create function materialize_raffle_award(uuid,uuid,int) returns void language sql as $$insert into public.raffle_awards values($2)$$;
`)
await db.exec(readFileSync('supabase/migrations/20261230215609_raffle_coin_checkout.sql','utf8'))
async function action(x){
 switch(x.op){
 case 'create':{
 const n=Number(x.total_numbers)
 if(!Number.isInteger(n)||n<2||n>1000||!x.title?.trim()||x.title.length>160||!(x.unit_price>0&&x.unit_price<=10000))throw Error('Revise os dados')
 x.max_quantity=n
 x.coin_tiers=validateRafflePriceTiers(x.coin_tiers??[],x.coin_price,n)
 return (await q('select save_raffle_prices($1,$2) id',[JSON.stringify(x),JSON.stringify(validateRafflePriceTiers(x.price_tiers??[],x.unit_price,n))]))[0].id
 }
 case 'credit':return q("insert into loyalty_ledger(customer_id,points,kind) values(auth.uid(),500,'adjustment')")
 case 'coins':return (await q('select buy_raffle_coins($1,$2,$3,$4,$5) id',[x.total,x.id,x.key,x.ns??null,x.qty??null]))[0].id
 case 'status':return q("update raffle_campaigns set status=case when status='paused' then 'open' else 'paused' end where id=$1",[x.id])
 case 'refund':return q('select refund_raffle_coins($1)',[x.id])
 case 'pix':return db.transaction(async tx=>{
 const c=(await tx.query("select * from raffle_campaigns where id=$1 and status='open' for update",[x.id])).rows[0]
 if(!c||!x.ns?.length||x.ns.some(n=>!Number.isInteger(n)||n<0||n>=c.total_numbers))throw Error('Seleção inválida')
 const total=rafflePriceQuote(c.unit_price,c.price_tiers,x.ns.length).total
 const o=(await tx.query("insert into raffle_orders(campaign_id,customer_id,request_key,amount,numbers,status,paid_at) values($1,auth.uid(),$2,$3,$4,'paid',now()) returning id",[x.id,x.key,total,x.ns])).rows[0]
 await tx.query('insert into raffle_allocations select $1,n,$2 from unnest($3::int[]) n',[x.id,o.id,x.ns])
 await tx.query("update raffle_campaigns set status='paused' where id=$1 and total_numbers=(select count(*) from raffle_allocations where campaign_id=$1)",[x.id])
 })
 }
}
const state=async()=>({campaigns:await q('select * from raffle_campaigns'),orders:await q('select * from raffle_orders order by paid_at desc'),balance:Number((await q('select get_customer_loyalty_balance() b'))[0].b)})
if(process.argv.includes('--test')){
 const create=mode=>action({op:'create',title:mode,total_numbers:10,unit_price:5,payment_mode:mode,coin_price:mode==='pix'?null:100,coin_tiers:mode==='pix'?[]:[{min_quantity:2,unit_price:80}]})
 const id=await create('coins'),both=await create('both'),pix=await create('pix')
 const x={op:'coins',id,key:crypto.randomUUID(),ns:[0,1],total:160}
 await assert.rejects(action(x),/insuficiente/)
 await action({op:'credit'})
 await assert.rejects(action({...x,id:pix}),/indisponíveis/)
 await assert.rejects(action({...x,op:'pix'}),/indisponível/)
 await assert.rejects(action({...x,total:200}),/Preço alterado/)
 const order=await action(x)
 assert.equal(await action(x),order)
 assert.equal((await state()).balance,340)
 await assert.rejects(action({...x,key:crypto.randomUUID()}),/reservadas/)
 await assert.rejects(action({op:'refund',id:order}),/Pause/)
 await action({op:'status',id})
 for(let i=0;i<2;i++)await action({op:'refund',id:order})
 assert.equal((await state()).balance,500)
 await action({...x,id:both,op:'pix',key:crypto.randomUUID()})
 await action({...x,id:both,key:crypto.randomUUID(),ns:null,qty:2})
 await q("insert into raffle_prizes values(gen_random_uuid(),$1,'instant',9)",[both])
 const used=(await state()).orders.flatMap(o=>o.numbers)
 const num=[2,3,4,5,6,7,8,9].find(n=>!used.includes(n))
 await q('update raffle_prizes set number=$1',[num])
 const win=await action({...x,id:both,key:crypto.randomUUID(),ns:[num],total:100})
 await action({op:'status',id:both})
 await assert.rejects(action({op:'refund',id:win}),/elegível/)
 assert.equal((await state()).orders.reduce((s,o)=>s+Number(o.amount),0),10)
 assert.equal((await state()).balance,240)
 console.log('OK Pix, CC, misto, preço, saldo, idempotência, conflito, estorno, automático, prêmio')
 await db.close()
}else createServer(async(req,res)=>{
 if(!['localhost:3000','127.0.0.1:3000'].includes(req.headers.host)){res.writeHead(403);return res.end()}
 res.setHeader('Cache-Control','no-store')
 if(req.method==='GET'&&req.url!='/state'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(readFileSync('scripts/raffle-cc-local.html'))}
 res.setHeader('Content-Type','application/json')
 try{
 let id
 if(req.method==='POST'){
 if(req.headers.origin!=='http://'+req.headers.host||req.headers['content-type']!=='application/json')throw Error('Origem inválida')
 let body=''
 for await(const chunk of req){body+=chunk;if(body.length>10000)throw Error('Dados inválidos')}
 id=await action(JSON.parse(body))
 }
 res.end(JSON.stringify({...await state(),id}))
 }catch(e){res.statusCode=400;res.end(JSON.stringify({error:e.message}))}
}).listen(3000,'127.0.0.1',()=>console.log('http://localhost:3000'))
