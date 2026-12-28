import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const read=file=>readFile(new URL(file,import.meta.url),'utf8');

// Cenario Patricia (28/12/2026), nao testado no estresse maximo:
// premio de rifa envio 29/12, obrigacao arrastada para 05/01 pelo
// adiamento parcial antigo, Pix avulso mirando 05/01, pagamento
// baixando na data errada, emissao 29/12 como empresa cancelada e
// devido novo criado no cancelamento.
test('Frete cenario Patricia: Pix mira a mercadoria mais antiga',async()=>{
 const db=new PGlite();
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const c='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
 const A='2026-12-29',B='2027-01-05';
 const obligation=async(day)=>scalar(
  `select coalesce((select status from public.shipment_freight_obligations
     where customer_id=$1 and shipping_date=$2
       and (status in('due','reserved') or (status in('paid','company') and consumed_at is null))
     order by created_at desc limit 1),'none')`,[c,day]);
 try{
  await db.exec(`
   create role service_role; create role anon; create role authenticated;
   create schema if not exists auth;
   create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
   create table public.customers(id uuid primary key);
   create table public.charges(id uuid primary key default gen_random_uuid(),customer_id uuid,status text,freight_amount numeric default 0,freight_period date,freight_shipping_date date,paid_at timestamptz,expires_at timestamptz,created_by uuid,created_at timestamptz default now());
   create table public.charge_freight_items(id uuid primary key default gen_random_uuid(),charge_id uuid,customer_id uuid,freight_period date,shipping_date date,freight_amount numeric,first_lot_id uuid,status text);
   create table public.lots(id uuid primary key default gen_random_uuid(),customer_id uuid,status text,shipping_date date,shipped_at timestamptz,arremate_value numeric default 30,voucher_amount numeric default 0,charge_id uuid,created_at timestamptz default now());
   create table public.logistics_pending(id uuid primary key default gen_random_uuid(),customer_id uuid,source_kind text,shipping_date date,cancelled_at timestamptz,shipment_id uuid,created_at timestamptz default now());
   create table public.store_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,payment_status text,fulfillment_status text default 'awaiting',freight_amount numeric default 0,paid_at timestamptz,expires_at timestamptz,shipment_id uuid,created_at timestamptz default now());
   create table public.store_order_items(id uuid primary key default gen_random_uuid(),order_id uuid,delivery_kind text);
   create table public.envelope_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text,kind text,freight_cents int default 0,shipment_id uuid,paid_at timestamptz,expires_at timestamptz,created_at timestamptz default now());
   create table public.shipments(id uuid primary key default gen_random_uuid(),customer_id uuid,batch_date date,status text,freight_payer text,created_by uuid,posted_at timestamptz,created_at timestamptz default now());
   create table public.shipment_lots(shipment_id uuid,lot_id uuid);
   create table public.shipment_freight_usage(charge_id uuid primary key,shipment_id uuid,customer_id uuid,created_at timestamptz default now());
   create table public.shipment_store_freight_usage(order_id uuid primary key,shipment_id uuid,customer_id uuid);
   create table public.lot_freight_waivers(lot_id uuid,customer_id uuid);
   create table public.shipment_freight_obligations(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text default 'due',origin_modality text,reserved_modality text,paid_modality text,charge_id uuid,store_order_id uuid,envelope_order_id uuid,reason text,paid_at timestamptz,consumed_shipment_id uuid,consumed_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
   create unique index shipment_freight_obligations_active_uidx
     on public.shipment_freight_obligations(customer_id,shipping_date)
     where status in('due','reserved','paid','company');
   create table public.shipment_freight_obligation_audit(id uuid primary key default gen_random_uuid(),obligation_id uuid,customer_id uuid,action text,old_status text,new_status text,old_shipping_date date,new_shipping_date date,actor uuid,reason text,created_at timestamptz default now());
   create function public.charge_freight_shipping_date(p_charge uuid) returns date language sql stable as $$
     select coalesce((select min(shipping_date) from public.charge_freight_items where charge_id=p_charge),
                     (select freight_shipping_date from public.charges where id=p_charge)) $$;
   create function public.available_shipment_freight(uuid,date) returns table(charge_id uuid) language sql as $$ select null::uuid where false $$;
   create function public.available_store_freight(uuid,date) returns table(order_id uuid) language sql as $$ select null::uuid where false $$;
   create function public.available_envelope_freight(uuid,date) returns table(order_id uuid) language sql as $$ select null::uuid where false $$;
   create function public.reconcile_freight_credit(uuid,date) returns integer language sql as $$ select 0 $$;
   create function public.claim_shipment_freight_before_unified(uuid) returns void language plpgsql as $$ begin end $$;
   create function public.assert_customer_shipping_ready_for_date_before_unified(uuid,date) returns void language plpgsql as $$ begin end $$;
   create function public.shipping_freight_states_before_unified(uuid[],date)
     returns table(customer_id uuid,status text) language sql as $$
     select c,'none' from unnest($1) c $$;
   create function public.has_staff_write() returns boolean language sql as $$ select true $$;
  `);
  await db.exec(await read('../supabase/migrations/20261228150000_frete_estresse_maximo.sql'));
  await db.query(`insert into public.customers values($1)`,[c]);

  // Premio de rifa 29/12 nasce com obrigacao na propria data.
  await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date)
    values($1,'raffle',$2)`,[c,A]);
  assert.equal(await obligation(A),'due','premio cria devido na data do item');
  // Item da semana seguinte e o arraste legado da obrigacao para B
  // (adiamento parcial anterior as PRs #97/#98).
  await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date)
    values($1,'raffle',$2)`,[c,B]);
  await db.query(`delete from public.shipment_freight_obligations
    where customer_id=$1 and shipping_date=$2`,[c,B]);
  await db.query(`update public.shipment_freight_obligations
    set shipping_date=$2 where customer_id=$1 and shipping_date=$3`,[c,B,A]);
  assert.equal(await obligation(A),'none','legado: 29/12 sem obrigacao viva');
  assert.equal(await obligation(B),'due','legado: obrigacao arrastada para 05/01');

  // Antes da correcao o Pix mirava B; com ela, mira A.
  await db.exec(await read('../supabase/migrations/20261228183000_frete_cenario_patricia.sql'));
  assert.equal(await scalar(
    `select shipping_date::text from public.get_due_freight_shipping_dates($1)`,[c]),A,
    'Pix avulso mira a mercadoria despachavel mais antiga');

  // Pagamento do Pix de A baixa em A, sem tocar o devido de B.
  const ch=await scalar(
   `insert into public.charges(customer_id,status,freight_amount,freight_shipping_date)
    values($1,'pending',20,$2) returning id`,[c,A]);
  await db.query(
   `insert into public.charge_freight_items(charge_id,customer_id,freight_period,shipping_date,freight_amount,status)
    values($1,$2,$3::date-7,$3,20,'pending')`,[ch,c,A]);
  await db.query(`update public.charges set status='approved',paid_at=now() where id=$1`,[ch]);
  assert.equal(await obligation(A),'paid','baixa cai na data da mercadoria');
  assert.equal(await obligation(B),'due','semana seguinte continua devida');
  assert.equal(await scalar(
    `select public.freight_unified_quote($1,$2)->>'status'`,[c,A]),'paid');

  // Emissao de A e cancelamento nao criam devido duplicado em A.
  const sh=await scalar(
   `insert into public.shipments(customer_id,batch_date,status,freight_payer)
    values($1,$2,'released','customer') returning id`,[c,A]);
  await db.query(`update public.shipments set status='cancelled' where id=$1`,[sh]);
  assert.equal(await obligation(A),'paid','cancelar etiqueta nao duplica devido');
  assert.equal(await scalar(
    `select count(*)::int from public.shipment_freight_obligations
      where customer_id=$1 and shipping_date=$2 and status='due'`,[c,A]),0);
 } finally { await db.close(); }
});
