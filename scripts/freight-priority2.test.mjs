import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const read=file=>readFile(new URL(file,import.meta.url),'utf8');

// Prioridade 2 (Daniel, 28/12/2026): consumo obrigatorio, cancelamento
// sem devido duplicado, reservada destrava, excecoes e auditoria.
// Casos reais: Ivan/Alan fantasma, Bruno/Eduardo cancelamento,
// Bruno Orcalino/Jefferson Luis reservada, Alan devido invisivel.
test('Frete P2: consumo, cancelamento, reservada, excecoes, auditoria',async()=>{
 const db=new PGlite();
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const cust=n=>`bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12,'0')}`;
 try{
  await db.exec(`
   create role service_role; create role anon; create role authenticated;
   create schema if not exists auth;
   create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
   create table public.customers(id uuid primary key);
   create table public.charges(id uuid primary key default gen_random_uuid(),customer_id uuid,status text,freight_amount numeric default 0,paid_at timestamptz);
   create table public.lots(id uuid primary key default gen_random_uuid(),customer_id uuid,status text,shipping_date date,shipped_at timestamptz,arremate_value numeric default 30,voucher_amount numeric default 0);
   create table public.logistics_pending(id uuid primary key default gen_random_uuid(),customer_id uuid,source_kind text,shipping_date date,cancelled_at timestamptz);
   create table public.store_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,payment_status text,fulfillment_status text,freight_amount numeric default 0,paid_at timestamptz);
   create table public.store_order_items(id uuid primary key default gen_random_uuid(),order_id uuid,delivery_kind text);
   create table public.envelope_orders(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text,kind text,freight_cents int default 0,shipment_id uuid);
   create table public.shipments(id uuid primary key default gen_random_uuid(),customer_id uuid,batch_date date,status text);
   create table public.shipment_freight_usage(charge_id uuid primary key,shipment_id uuid,customer_id uuid,created_at timestamptz default now());
   create table public.shipment_store_freight_usage(order_id uuid primary key,shipment_id uuid,customer_id uuid);
   create table public.shipment_freight_obligations(id uuid primary key default gen_random_uuid(),customer_id uuid,shipping_date date,status text,origin_modality text,reserved_modality text,paid_modality text,charge_id uuid,store_order_id uuid,envelope_order_id uuid,reason text,paid_at timestamptz,consumed_shipment_id uuid,consumed_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
   create function public.freight_obligation_ensure(p_customer uuid,p_day date,p_origin text) returns uuid language plpgsql as $$
   declare oid uuid; begin
     select id into oid from public.shipment_freight_obligations where customer_id=p_customer and shipping_date=p_day and status in('due','reserved','paid','company');
     if found then return oid; end if;
     insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values(p_customer,p_day,'due',p_origin) returning id into oid;
     return oid; end $$;
   create function public.freight_obligation_on_date_change(p_customer uuid,p_from date,p_to date,p_origin text) returns void language plpgsql as $$
   declare v_remaining int; begin
     select (select count(*) from public.lots where customer_id=p_customer and shipping_date=p_from and status in('paid','pending_payment') and shipped_at is null)
          + (select count(*) from public.logistics_pending where customer_id=p_customer and shipping_date=p_from and cancelled_at is null)
          + (select count(*) from public.store_orders where customer_id=p_customer and shipping_date=p_from and payment_status='paid' and fulfillment_status<>'fulfilled')
       into v_remaining;
     if v_remaining=0 then
       update public.shipment_freight_obligations set shipping_date=p_to,updated_at=now()
        where customer_id=p_customer and shipping_date=p_from and status in('due','paid','company');
     end if;
     perform public.freight_obligation_ensure(p_customer,p_to,p_origin);
   end $$;
  `);
  await db.exec(await read('../supabase/migrations/20261228143000_frete_prioridade2_consumo_auditoria.sql'));
  const obligation=async(c,day)=>scalar(
    `select coalesce((select status from public.shipment_freight_obligations where customer_id=$1 and shipping_date=$2 and status in('due','reserved','paid','company') order by created_at desc limit 1),'none')`,[c,day]);

  // Ivan: pago sem fonte, caixa motoboy entregue consome na hora.
  const ivan=cust(1);
  await db.query(`insert into public.customers values($1)`,[ivan]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-11-10','paid','auction')`,[ivan]);
  await db.query(`insert into public.shipments(customer_id,batch_date,status) values($1,'2026-11-10','delivered')`,[ivan]);
  assert.notEqual(await scalar(`select consumed_at from public.shipment_freight_obligations where customer_id=$1`,[ivan]),null,
    'saida consome mesmo pago sem fonte');
  assert.equal(await scalar(`select count(*)::int from public.freight_exceptions(null) where customer_id=$1 and kind='paid_past_unconsumed'`,[ivan]),0);

  // Bruno/Eduardo: cancelar etiqueta libera consumo, nao cria devido.
  const bruno=cust(2);
  await db.query(`insert into public.customers values($1)`,[bruno]);
  await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality) values($1,'2026-12-29','paid','auction')`,[bruno]);
  const ship=await scalar(`insert into public.shipments(customer_id,batch_date,status) values($1,'2026-12-29','released') returning id`,[bruno]);
  assert.notEqual(await scalar(`select consumed_at from public.shipment_freight_obligations where customer_id=$1`,[bruno]),null);
  await db.query(`update public.shipments set status='cancelled' where id=$1`,[ship]);
  assert.equal(await obligation(bruno,'2026-12-29'),'paid','cancelar nao duplica devido');
  assert.equal(await scalar(`select consumed_at from public.shipment_freight_obligations where customer_id=$1 and status='paid'`,[bruno]),null,
    'consumo liberado para reemitir');

  // Reservada com Pix aprovado destrava; expirado volta devido.
  const orcalino=cust(3), jefferson=cust(4);
  for(const [c,st] of [[orcalino,'approved'],[jefferson,'expired']]){
    await db.query(`insert into public.customers values($1)`,[c]);
    const ch=await scalar(`insert into public.charges(customer_id,status,freight_amount) values($1,$2,20) returning id`,[c,st]);
    await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality,charge_id) values($1,'2026-12-29','reserved','auction',$2)`,[c,ch]);
    assert.equal(await scalar(`select count(*)::int from public.freight_exceptions('2026-12-29') where customer_id=$1 and kind='reserved_stuck'`,[c]),1);
  }
  await db.query(`select public.freight_reserved_sweep()`);
  assert.equal(await obligation(orcalino,'2026-12-29'),'paid','aprovado destrava');
  assert.equal(await obligation(jefferson,'2026-12-29'),'due','expirado volta devido');

  // Alan: devido sem obrigacao aparece como excecao.
  const alan=cust(5);
  await db.query(`insert into public.customers values($1)`,[alan]);
  await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date) values($1,'raffle','2026-12-29')`,[alan]);
  assert.equal(await scalar(`select count(*)::int from public.freight_exceptions('2026-12-29') where customer_id=$1 and kind='due_without_obligation'`,[alan]),1);

  // Primeiro produto loja nasce obrigacao; adiamento parcial cobra
  // destino, total move sem recobrar.
  const loja=cust(6);
  await db.query(`insert into public.customers values($1)`,[loja]);
  const order=await scalar(`insert into public.store_orders(customer_id,shipping_date,payment_status,fulfillment_status) values($1,'2026-12-29','paid','pending') returning id`,[loja]);
  await db.query(`insert into public.store_order_items(order_id,delivery_kind) values($1,'physical')`,[order]);
  await db.query(`update public.store_orders set shipping_date='2026-12-29' where id=$1`,[order]);
  assert.equal(await obligation(loja,'2026-12-29'),'due','primeiro produto loja cria obrigacao');
  await db.query(`update public.shipment_freight_obligations set status='paid' where customer_id=$1`,[loja]);
  await db.query(`insert into public.lots(customer_id,status,shipping_date) values($1,'paid','2026-12-29')`,[loja]);
  await db.query(`update public.store_orders set shipping_date='2027-01-05' where id=$1`,[order]);
  assert.equal(await obligation(loja,'2026-12-29'),'paid','parcial: origem fica');
  assert.equal(await obligation(loja,'2027-01-05'),'due','parcial: destino cobra');
  await db.query(`delete from public.lots where customer_id=$1`,[loja]);
  await db.query(`update public.store_orders set shipping_date='2027-01-12' where id=$1`,[order]);
  assert.equal(await obligation(loja,'2027-01-12'),'due','total: obrigacao acompanha sem nova paga');

  // Auditoria registrou mudancas.
  assert.ok(Number(await scalar(`select count(*) from public.shipment_freight_obligation_audit`))>5);
 } finally { await db.close(); }
});
