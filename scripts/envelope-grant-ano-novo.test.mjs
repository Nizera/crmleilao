import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION='supabase/migrations/20261231170000_grant_ano_novo_bonus.sql';
async function setup(){
 const db=new PGlite();
 await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.envelope_orders(
   id uuid primary key default gen_random_uuid(), kind text not null,
   catalog_id text not null, quantity int not null, snapshot jsonb not null,
   amount_cents int not null, freight_cents int not null default 0,
   status text not null default 'paid', paid_at timestamptz,
   admin_grant_batch uuid, grant_logistics_id uuid);
  create table public.envelope_units(
   id uuid primary key default gen_random_uuid(), order_id uuid,
   sequence int, opened_at timestamptz);
  create table public.envelope_new_year_stock(
   finish text not null, code text not null, title text not null,
   order_id uuid references public.envelope_orders(id), position int,
   primary key(finish,code), unique(order_id,position));
  insert into public.envelope_new_year_stock(finish,code,title)
   select 'Prizm','X'||x,'X'||x from generate_series(1,20)x;`);
 await db.exec(fs.readFileSync(MIGRATION,'utf8'));
 await db.exec(`
  create trigger price_new_year before insert on public.envelope_orders
   for each row when (new.catalog_id='ano-novo')
   execute function public.price_new_year_packs();
  create trigger reserve_new_year after insert or update of status,quantity
   on public.envelope_orders for each row when (new.catalog_id='ano-novo')
   execute function public.reserve_new_year_packs();`);
 return db;
}
const one=async(db,sql,p)=>(await db.query(sql,p)).rows[0];
const free=async db=>(await one(db,`select count(*)::int n from public.envelope_new_year_stock where order_id is null`)).n;

test('bônus Ano Novo R$0 reserva pool sem repetir; compra mantém preço',async()=>{
 const db=await setup();
 const grant=await one(db,`insert into public.envelope_orders(kind,catalog_id,quantity,snapshot,amount_cents,paid_at,admin_grant_batch,grant_logistics_id)
  values('pack','ano-novo',3,'{"price_cents":0}',0,now(),gen_random_uuid(),gen_random_uuid()) returning id,amount_cents`);
 assert.equal(grant.amount_cents,0);
 assert.equal(await free(db),17);
 const held=await one(db,`select count(*)::int n,count(distinct code)::int d from public.envelope_new_year_stock where order_id=$1`,[grant.id]);
 assert.deepEqual(held,{n:3,d:3});
 const buy=await one(db,`insert into public.envelope_orders(kind,catalog_id,quantity,snapshot,amount_cents)
  values('pack','ano-novo',4,'{"price_cents":3500}',1) returning id,amount_cents`);
 assert.equal(buy.amount_cents,12000);
 assert.equal(await free(db),13);
 // Concessão parcial/disfarçada rejeitada sem consumir pool.
 await assert.rejects(db.query(`insert into public.envelope_orders(kind,catalog_id,quantity,snapshot,amount_cents,admin_grant_batch)
  values('pack','ano-novo',1,'{"price_cents":0}',0,gen_random_uuid())`));
 await assert.rejects(db.query(`insert into public.envelope_orders(kind,catalog_id,quantity,snapshot,amount_cents)
  values('pack','ano-novo',1,'{"price_cents":0}',0)`));
 assert.equal(await free(db),13);
 // Cancelar bônus não aberto devolve ao pool.
 await db.query(`update public.envelope_orders set status='cancelled' where id=$1`,[grant.id]);
 assert.equal(await free(db),16);
});
