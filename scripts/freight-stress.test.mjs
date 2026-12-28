import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const read=file=>readFile(new URL(file,import.meta.url),'utf8');

// Estresse maximo 28/12/2026: cada falha consolidada dos 3 testadores
// vira um caso, mais a equivalencia dos casos reais de hoje (Ivan/Alan,
// Bruno Amim, Andre Luis, Bruno Orcalino, Joao Felippe, Eduardo).
test('Frete estresse: orfa, adiamento, duplicado, caixa, claim, loja, excecoes',async()=>{
 const db=new PGlite();
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const cust=n=>`cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12,'0')}`;
 let seq=0;
 const newCust=async()=>{const c=cust(++seq);await db.query(`insert into public.customers values($1)`,[c]);return c;};
 const obligation=async(c,day)=>scalar(
  `select coalesce((select status from public.shipment_freight_obligations
     where customer_id=$1 and shipping_date=$2
       and (status in('due','reserved') or (status in('paid','company') and consumed_at is null))
     order by created_at desc limit 1),'none')`,[c,day]);
 const lot=async(c,day,value=50,status='paid')=>scalar(
  `insert into public.lots(customer_id,status,shipping_date,arremate_value)
   values($1,$2,$3,$4) returning id`,[c,status,day,value]);
 const charge=async(c,day,status='pending',expires=null)=> {
  const id=await scalar(
   `insert into public.charges(customer_id,status,freight_amount,freight_shipping_date,expires_at,paid_at)
    values($1,$2,20,$3,$4,case when $2='approved' then now() end) returning id`,
   [c,status,day,expires]);
  await db.query(
   `insert into public.charge_freight_items(charge_id,customer_id,freight_period,shipping_date,freight_amount,status)
    values($1,$2,$3::date-7,$3,20,$4)`,[id,c,day,status]);
  return id;
 };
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
  const D1='2026-12-29',D2='2027-01-05',D3='2027-01-12';

  // ALTA1: lote cancelado fecha devido orfao; Pix avulso nao cobra.
  {
   const c=await newCust(); const l=await lot(c,D1);
   assert.equal(await obligation(c,D1),'due');
   await db.query(`update public.lots set status='cancelled' where id=$1`,[l]);
   assert.equal(await obligation(c,D1),'none','devido orfao cancelado');
   assert.equal(await scalar(`select count(*)::int from public.get_due_freight_shipping_dates($1)`,[c]),0,
    'sem mercadoria, sem Pix de frete');
   // Rifa e pacotinho cancelados idem.
   const p=await scalar(`insert into public.logistics_pending(customer_id,source_kind,shipping_date)
     values($1,'raffle',$2) returning id`,[c,D2]);
   assert.equal(await obligation(c,D2),'due');
   await db.query(`update public.logistics_pending set cancelled_at=now() where id=$1`,[p]);
   assert.equal(await obligation(c,D2),'none','premio cancelado nao deixa devido');
  }

  // ALTA2: adiamento total com Pix pendente move a reservada e a data
  // gravada; aprovacao baixa no destino, sem segundo frete.
  {
   const c=await newCust(); const l=await lot(c,D1,50,'pending_payment');
   const ch=await charge(c,D1,'pending');
   assert.equal(await obligation(c,D1),'reserved');
   await db.query(`update public.lots set shipping_date=$2 where id=$1`,[l,D2]);
   assert.equal(await obligation(c,D1),'none','reservada saiu da origem');
   assert.equal(await obligation(c,D2),'reserved','reservada acompanha o adiamento total');
   assert.equal(await scalar(`select shipping_date::text from public.charge_freight_items where charge_id=$1`,[ch]),D2,
    'data gravada na cobranca acompanha');
   await db.query(`update public.charges set status='approved',paid_at=now() where id=$1`,[ch]);
   assert.equal(await obligation(c,D2),'paid');
   assert.equal(await scalar(`select count(*)::int from public.shipment_freight_obligations
     where customer_id=$1 and status in('due','reserved')`,[c]),0,'sem segundo frete');
  }

  // MEDIA: adiamento total origem paga, destino devido preexistente
  // (edicao direta) nao recobra: destino cancela, paga acompanha.
  {
   const c=await newCust(); const l=await lot(c,D1);
   await db.query(`update public.shipment_freight_obligations set status='paid',paid_at=now() where customer_id=$1`,[c]);
   await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
     values($1,$2,'due','auction')`,[c,D2]);
   await db.query(`update public.lots set shipping_date=$2 where id=$1`,[l,D2]);
   assert.equal(await obligation(c,D2),'paid','paga acompanha sem recobrar');
   assert.equal(await scalar(`select count(*)::int from public.shipment_freight_obligations
     where customer_id=$1 and status='due'`,[c]),0);
  }

  // Equivalencia Bruno Amim: adiamento parcial mantem origem paga e
  // cobra o destino; Pix da origem baixa na origem.
  {
   const c=await newCust(); await lot(c,D1); const moved=await lot(c,D1);
   const ch=await charge(c,D1,'pending');
   await db.query(`update public.lots set shipping_date=$2 where id=$1`,[moved,D2]);
   assert.equal(await obligation(c,D1),'reserved','parcial: origem fica');
   assert.equal(await obligation(c,D2),'due','parcial: destino cobra');
   await db.query(`update public.charges set status='approved',paid_at=now() where id=$1`,[ch]);
   assert.equal(await obligation(c,D1),'paid','Pix baixa na data gravada');
   assert.equal(await obligation(c,D2),'due');
  }

  // ALTA3: segundo Pix aprovado nao sobrescreve; vira credito que
  // cobre o proximo devido (caso Andre Luis). Estorno do segundo
  // mantem a primeira amarra; estorno do primeiro promove o credito.
  {
   const c=await newCust(); await lot(c,D1);
   const first=await charge(c,D1,'approved');
   assert.equal(await obligation(c,D1),'paid');
   const second=await charge(c,D1,'approved');
   assert.equal(await scalar(`select charge_id from public.shipment_freight_obligations
     where customer_id=$1 and status='paid'`,[c]),first,'amarra nao sobrescrita');
   assert.equal(await scalar(`select count(*)::int from public.shipment_freight_credits
     where customer_id=$1 and status='available'`,[c]),1,'duplicado vira credito visivel');
   await db.query(`update public.charges set status='rejected' where id=$1`,[second]);
   assert.equal(await obligation(c,D1),'paid','estorno do segundo nao derruba o primeiro');
   assert.equal(await scalar(`select count(*)::int from public.shipment_freight_credits
     where customer_id=$1 and status='available'`,[c]),0,'credito do estornado some');
   const third=await charge(c,D1,'approved');
   await db.query(`update public.charges set status='rejected' where id=$1`,[first]);
   assert.equal(await obligation(c,D1),'paid','credito promovido no estorno do primeiro');
   assert.equal(await scalar(`select charge_id from public.shipment_freight_obligations
     where customer_id=$1 and status='paid'`,[c]),third);
   // Credito cobre devido futuro sem Pix novo.
   const c2=await newCust(); await lot(c2,D1);
   await charge(c2,D1,'approved'); await charge(c2,D1,'approved');
   await lot(c2,D2);
   assert.equal(await obligation(c2,D2),'paid','credito aplicado no proximo envio');
   // Pix apos empresa vira credito, empresa nao vira paga.
   const c3=await newCust(); await lot(c3,D1);
   await db.query(`update public.shipment_freight_obligations set status='company' where customer_id=$1`,[c3]);
   await charge(c3,D1,'approved');
   assert.equal(await obligation(c3,D1),'company');
   assert.equal(await scalar(`select count(*)::int from public.shipment_freight_credits
     where customer_id=$1 and status='available'`,[c3]),1,'Pix apos empresa nao some');
  }

  // ALTA4+ALTA5: caixa sai sem pago aparece; pagamento posterior nasce
  // consumido por ela e segunda caixa explode no claim, antes do debito.
  {
   const c=await newCust(); const l=await lot(c,D1);
   const box=await scalar(`insert into public.shipments(customer_id,batch_date,status)
     values($1,$2,'posted') returning id`,[c,D1]);
   await db.query(`insert into public.shipment_lots values($1,$2)`,[box,l]);
   await db.query(`update public.lots set status='shipped',shipped_at=now() where id=$1`,[l]);
   assert.equal(await scalar(`select count(*)::int from public.freight_exceptions($2)
     where customer_id=$1 and kind='shipped_without_freight'`,[c,D1]),1,'saida sem pago visivel');
   await charge(c,D1,'approved');
   assert.equal(await scalar(`select consumed_shipment_id from public.shipment_freight_obligations
     where customer_id=$1 and status='paid'`,[c]),box,'pagamento posterior consumido pela caixa que saiu');
   const box2=await scalar(`insert into public.shipments(customer_id,batch_date,status)
     values($1,$2,'pending') returning id`,[c,D1]);
   await assert.rejects(db.query(`select public.claim_shipment_freight($1)`,[box2]),
     /ja foi utilizado|frete pendente/,'segunda caixa bloqueada no claim');
  }

  // ALTA5: revert released->pending libera consumo; cancelar idem;
  // consumo duplicado explode no claim com etiqueta ainda pending.
  {
   const c=await newCust(); await lot(c,D1); await charge(c,D1,'approved');
   const box=await scalar(`insert into public.shipments(customer_id,batch_date,status)
     values($1,$2,'pending') returning id`,[c,D1]);
   await db.query(`select public.claim_shipment_freight($1)`,[box]);
   assert.notEqual(await scalar(`select consumed_at from public.shipment_freight_obligations
     where customer_id=$1 and status='paid'`,[c]),null,'claim consome antes do debito');
   await db.query(`update public.shipments set status='released' where id=$1`,[box]);
   await db.query(`update public.shipments set status='pending' where id=$1`,[box]);
   assert.equal(await scalar(`select consumed_at from public.shipment_freight_obligations
     where customer_id=$1 and status='paid'`,[c]),null,'revert libera o consumo preso');
   await db.query(`select public.claim_shipment_freight($1)`,[box]);
   const box2=await scalar(`insert into public.shipments(customer_id,batch_date,status)
     values($1,$2,'pending') returning id`,[c,D1]);
   await assert.rejects(db.query(`select public.claim_shipment_freight($1)`,[box2]),
     /ja foi utilizado/,'duplicado explode antes do debito');
   await db.query(`update public.shipments set status='cancelled' where id=$1`,[box]);
   assert.equal(await scalar(`select consumed_at from public.shipment_freight_obligations
     where customer_id=$1 and status='paid'`,[c]),null,'cancelar libera para reemitir');
  }

  // MEDIA loja: pedido antes dos itens; primeiro item fisico cria,
  // remover o ultimo fecha o orfao.
  {
   const c=await newCust();
   const order=await scalar(`insert into public.store_orders(customer_id,shipping_date,payment_status)
     values($1,$2,'paid') returning id`,[c,D1]);
   assert.equal(await obligation(c,D1),'none');
   const item=await scalar(`insert into public.store_order_items(order_id,delivery_kind)
     values($1,'physical') returning id`,[order]);
   assert.equal(await obligation(c,D1),'due','primeiro produto da loja cria obrigacao');
   assert.equal(await scalar(`select count(*)::int from public.freight_exceptions($2)
     where customer_id=$1 and kind='due_without_obligation'`,[c,D1]),0);
   await db.query(`delete from public.store_order_items where id=$1`,[item]);
   assert.equal(await obligation(c,D1),'none','sem item fisico, sem devido orfao');
  }

  // MEDIA: lote novo na data de caixa postada ganha novo devido;
  // na data de etiqueta so liberada nao recobra (Joao Felippe).
  {
   const c=await newCust(); const l=await lot(c,D1); await charge(c,D1,'approved');
   const box=await scalar(`insert into public.shipments(customer_id,batch_date,status)
     values($1,$2,'pending') returning id`,[c,D1]);
   await db.query(`select public.claim_shipment_freight($1)`,[box]);
   await db.query(`insert into public.shipment_lots values($1,$2)`,[box,l]);
   await db.query(`update public.shipments set status='released' where id=$1`,[box]);
   await lot(c,D1);
   assert.equal(await obligation(c,D1),'none','etiqueta liberada nao recobra item que pode entrar');
   await db.query(`update public.shipments set status='posted',posted_at=now() where id=$1`,[box]);
   await lot(c,D1);
   assert.equal(await obligation(c,D1),'due','caixa postada: novo frete da mesma data');
   assert.equal(await scalar(`select count(*)::int from public.get_due_freight_shipping_dates($1)
     where shipping_date=$2`,[c,D1]),1,'novo devido cobravel e visivel');
  }

  // MEDIA: reservada sem fonte e vencida destravam no sweep;
  // Orcalino (aprovado) vira paga.
  {
   const c=await newCust(); await lot(c,D1);
   await db.query(`update public.shipment_freight_obligations
     set status='reserved',charge_id=null where customer_id=$1`,[c]);
   assert.equal(await scalar(`select count(*)::int from public.freight_exceptions($2)
     where customer_id=$1 and kind='reserved_stuck'`,[c,D1]),1,'sem fonte visivel');
   await db.query(`select public.freight_reserved_sweep()`);
   assert.equal(await obligation(c,D1),'due','sem fonte volta devido');
   const c2=await newCust(); await lot(c2,D1,'50','pending_payment');
   await charge(c2,D1,'pending','2020-01-01T00:00:00Z');
   assert.equal(await obligation(c2,D1),'reserved');
   await db.query(`select public.freight_reserved_sweep()`);
   assert.equal(await obligation(c2,D1),'due','Pix vencido nao trava a reserva');
   const c3=await newCust(); await lot(c3,D1);
   const ch=await charge(c3,D1,'pending');
   await db.query(`update public.charges set status='approved',paid_at=now() where id=$1`,[ch]);
   assert.equal(await obligation(c3,D1),'paid','Orcalino: aprovado destrava');
  }

  // Equivalencia Ivan/Alan: pago sem fonte, motoboy entregue consome;
  // devido invisivel do Alan aparece e cobra.
  {
   const c=await newCust();
   await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
     values($1,'2026-11-10','paid','auction')`,[c]);
   await db.query(`insert into public.shipments(customer_id,batch_date,status)
     values($1,'2026-11-10','delivered')`,[c]);
   assert.notEqual(await scalar(`select consumed_at from public.shipment_freight_obligations
     where customer_id=$1`,[c]),null,'motoboy consome pago sem fonte');
   const alan=await newCust();
   await db.query(`insert into public.logistics_pending(customer_id,source_kind,shipping_date)
     values($1,'raffle',$2)`,[alan,D1]);
   assert.equal(await obligation(alan,D1),'due');
   assert.equal(await scalar(`select count(*)::int from public.get_due_freight_shipping_dates($1)`,[alan]),1,
    'devido de rifa sem lote cobra Pix avulso');
  }

  // BAIXA: batch_date postada nao muda; entregue nao cancela;
  // company passado sem consumo entra nas excecoes.
  {
   const c=await newCust();
   const box=await scalar(`insert into public.shipments(customer_id,batch_date,status,posted_at)
     values($1,$2,'posted',now()) returning id`,[c,D1]);
   await assert.rejects(db.query(`update public.shipments set batch_date=$2 where id=$1`,[box,D2]),
     /postada/);
   await db.query(`update public.shipments set status='delivered' where id=$1`,[box]);
   await assert.rejects(db.query(`update public.shipments set status='cancelled' where id=$1`,[box]),
     /entregue/);
   await db.query(`insert into public.shipment_freight_obligations(customer_id,shipping_date,status,origin_modality)
     values($1,'2026-11-10','company','external')`,[c]);
   assert.equal(await scalar(`select count(*)::int from public.freight_exceptions(null)
     where customer_id=$1 and kind='company_past_unconsumed'`,[c]),1);
  }

  // Auditoria: ator do servidor, caixa gravada, reason antigo nao repete.
  {
   const c=await newCust(); await lot(c,D1); await charge(c,D1,'approved');
   const actor=cust(900);
   const box=await scalar(`insert into public.shipments(customer_id,batch_date,status)
     values($1,$2,'pending') returning id`,[c,D1]);
   await db.query(`select public.claim_shipment_freight($1,$2)`,[box,actor]);
   assert.equal(await scalar(`select actor from public.shipment_freight_obligation_audit
     where customer_id=$1 order by created_at desc,id desc limit 1`,[c]),actor,
    'ator do servidor gravado');
   assert.equal(await scalar(`select shipment_id from public.shipment_freight_obligation_audit
     where customer_id=$1 order by created_at desc,id desc limit 1`,[c]),box,
    'caixa do consumo gravada');
   await db.query(`update public.shipment_freight_obligations set reason='motivo um'
     where customer_id=$1 and status='paid'`,[c]);
   await db.query(`update public.shipment_freight_obligations set updated_at=now()
     where customer_id=$1 and status='paid'`,[c]);
   assert.equal(await scalar(`select reason from public.shipment_freight_obligation_audit
     where customer_id=$1 order by created_at desc,id desc limit 1`,[c]),null,
    'reason antigo nao se repete como se fosse da mudanca');
  }
 } finally { await db.close(); }
});
