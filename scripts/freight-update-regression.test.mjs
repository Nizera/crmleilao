import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { freightFixture } from './helpers/freight-unified-fixture.mjs';
import { envelopeGrantFixture } from './helpers/envelope-grant-fixture.mjs';

// Permite demonstrar que as mesmas regressões falham sem a migração corretiva.
const correction = process.env.FREIGHT_REGRESSION_BASELINE === '1' ? '' : fs.readFileSync(new URL('../supabase/migrations/20261210233226_fix_freight_move_permissions_and_declared_value.sql', import.meta.url), 'utf8');
const FROM = '2099-11-17', TO = '2099-11-24';

async function fixture() {
  const setup = await freightFixture();
  const { db } = setup;
  await db.exec(`
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$select '11111111-1111-4111-8111-111111111111'::uuid$$;
    create function has_staff_write() returns boolean language sql stable as
      $$select coalesce(current_setting('test.staff',true),'false')='true'$$;
    create table app_settings(id boolean primary key, shipping_weekday integer);
    insert into app_settings values(true,2);
    alter table lots add column code text, add column shipped_at timestamptz, add column moved_at timestamptz;
    alter table logistics_pending add column code text, add column moved_at timestamptz, add column moved_by uuid;
    alter table store_orders add column code text, add column boxed_at timestamptz,
      add column handled_by uuid, add column updated_at timestamptz default now();
    create table store_order_items(id uuid primary key default gen_random_uuid(),order_id uuid,delivery_kind text);
    alter table shipments add column code text, add column created_at timestamptz default now();
    alter table envelope_units add column customer_id uuid, add column logistics_id uuid;
    create table report_shipment_postponements(
      id bigint generated always as identity primary key,batch_id uuid,item_kind text,item_id uuid,
      customer_id uuid,from_day date,to_day date,previous_shipment_id uuid,previous_shipment_code text,
      previous_shipment_status text,reason text,responsible_name text,created_by uuid,
      created_at timestamptz default now());
    grant usage on schema public,auth to authenticated;
    create table shipment_freight_usage(charge_id uuid,shipment_id uuid);
    create table shipment_store_freight_usage(order_id uuid,shipment_id uuid);
    create function freight_period_for_shipping_date(p_day date) returns date
      language sql immutable as $$select p_day-7$$;
    create or replace function next_shipping_date(p_date date) returns date language sql immutable as $$
      select p_date+case when (2-extract(dow from p_date)::int+7)%7=0 then 7
        else (2-extract(dow from p_date)::int+7)%7 end $$;
  `);
  const legacy=fs.readFileSync('supabase/migrations/20261207212000_external_freight_period.sql','utf8');
  const begin=legacy.indexOf('create or replace function public.record_external_freight_payment(');
  const end=legacy.indexOf('revoke all on function public.record_external_freight_payment',begin);
  await db.exec(legacy.slice(begin,end).replace('function public.record_external_freight_payment(',
    'function public.record_external_freight_payment_before_unified('));
  // Os fallbacks legados devem usar o crédito real, não stubs sempre vazios.
  const credit=fs.readFileSync('supabase/migrations/20261207203000_freight_credit_by_shipment_date.sql','utf8');
  for(const name of ['charge_freight_shipping_date','earlier_freight_need','available_shipment_freight','available_store_freight','available_envelope_freight']) {
    const start=credit.indexOf('create or replace function public.'+name+'(');
    await db.exec(credit.slice(start,credit.indexOf('revoke all on function',start)));
  }
  await db.exec(fs.readFileSync('supabase/migrations/20261209234500_alterar_envio_reteste.sql','utf8'));
  if (correction.trim()) await db.exec(correction);
  return setup;
}

async function change(db, { lots = [], issues = [], stores = [], target = TO, direction = 'postpone' }) {
  return (await db.query(`select change_report_items_shipping($1::uuid[],$2::uuid[],$3::uuid[],
    'Cliente solicitou separar os envios','Operador local',$4::uuid,$5,$6::date) result`,
  [lots,issues,stores,crypto.randomUUID(),direction,target])).rows[0].result;
}
const active = async (db,c) => (await db.query(`select shipping_date::text as day,status
  from shipment_freight_obligations where customer_id=$1 and status<>'cancelled' order by shipping_date`,[c])).rows;

test('frete por fora: equipe autenticada registra uma vez; cliente/viewer e anônimo não podem', async () => {
  const {db,customer,scalar} = await fixture();
  try {
    const c = await customer();
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select record_external_freight_payment($1,$2,$3)',[c,FROM,'Recebido por fora']), /Acesso negado/);
    await db.exec("select set_config('test.staff','true',false)");
    const receipt = await scalar('select record_external_freight_payment($1,$2,$3)',[c,FROM,'Recebido por fora']);
    assert.ok(receipt);
    assert.equal(await scalar('select record_external_freight_payment($1,$2,$3)',[c,FROM,'Recebido por fora']),receipt);
    await assert.rejects(db.query('select move_freight_obligation_if_empty($1,$2,$3)',[c,FROM,TO]),/permission denied/);
    await db.exec('reset role');
    assert.deepEqual(await active(db,c),[{day:FROM,status:'paid'}]);
    assert.equal(await scalar('select count(*)::int from charges where customer_id=$1',[c]),1);
    await db.exec('set role anon');
    await assert.rejects(db.query('select record_external_freight_payment($1,$2,$3)',[c,FROM,'Recebido por fora']), /permission denied/);
  } finally { await db.close(); }
});

test('alterar envio parcial de rifa conserva crédito na origem e cobra somente o novo envio', async () => {
  const {db,customer,scalar} = await fixture();
  try {
    const c = await customer();
    const rows=(await db.query(`insert into logistics_pending(customer_id,code,source_kind,shipping_date)
      values($1,'R1','raffle',$2),($1,'R2','raffle',$2) returning id`,[c,FROM])).rows;
    await db.query("update shipment_freight_obligations set status='paid',paid_modality='external' where customer_id=$1",[c]);
    await db.exec("select set_config('test.staff','true',false)");
    assert.equal((await change(db,{issues:[rows[0].id]})).changed,1);
    assert.deepEqual(await active(db,c),[{day:FROM,status:'paid'},{day:TO,status:'due'}]);
    assert.equal(await scalar('select freight_amount::int from get_due_freight_periods($1)',[c]),20);
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,FROM])).status,'paid');
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,TO])).status,'due');
    // Ao mover o último item, o crédito acompanha: não sobra segundo crédito pago.
    await change(db,{issues:[rows[1].id]});
    assert.deepEqual(await active(db,c),[{day:TO,status:'paid'}]);
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,FROM])).status,'due');
  } finally { await db.close(); }
});

test('alterar pedido pago transfere um só crédito, inclusive na volta e após atualizar o pagamento', async () => {
  const {db,customer,scalar} = await fixture();
  try {
    const c=await customer();
    const order=await scalar(`insert into store_orders(customer_id,code,payment_status,freight_amount,shipping_date,paid_at)
      values($1,'S1','paid',20,$2,now()) returning id`,[c,FROM]);
    await db.query("insert into store_order_items(order_id,delivery_kind) values($1,'physical')",[order]);
    await db.exec("select set_config('test.staff','true',false)");
    await change(db,{stores:[order]});
    assert.deepEqual(await active(db,c),[{day:TO,status:'paid'}]);
    await db.query("update store_orders set payment_status='paid' where id=$1",[order]);
    assert.deepEqual(await active(db,c),[{day:TO,status:'paid'}]);
    await change(db,{stores:[order],target:FROM,direction:'anticipate'});
    assert.deepEqual(await active(db,c),[{day:FROM,status:'paid'}]);
    // Com outro item na origem, pagamento desse pedido não vira crédito em duas datas.
    await db.query("insert into lots(customer_id,status,shipping_date) values($1,'paid',$2)",[c,FROM]);
    await change(db,{stores:[order]});
    await db.query("update store_orders set payment_status='paid' where id=$1",[order]);
    assert.deepEqual(await active(db,c),[{day:FROM,status:'paid'},{day:TO,status:'due'}]);
    const due=(await db.query('select freight_period::text,first_lot_id,freight_amount::int amount from get_due_freight_periods($1)',[c])).rows;
    assert.deepEqual(due,[{freight_period:'2099-11-17',first_lot_id:null,amount:20}]);
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,TO])).status,'due');
  } finally { await db.close(); }
});

test('pacotinho pago/reservado não duplica crédito quando sua data muda', async () => {
  const {db,customer,scalar} = await fixture();
  try {
    for (const status of ['paid','pending']) {
      const c=await customer();
      const order=await scalar(`insert into envelope_orders(customer_id,kind,status,shipping_date,amount_cents,freight_cents)
        values($1,'pack',$2,$3,7990,2000) returning id`,[c,status,FROM]);
      await db.query('update envelope_orders set shipping_date=$2 where id=$1',[order,TO]);
      assert.deepEqual(await active(db,c),[{day:TO,status:status==='paid'?'paid':'reserved'}]);
      await db.query("update envelope_orders set status='paid' where id=$1",[order]);
      assert.deepEqual(await active(db,c),[{day:TO,status:'paid'}]);
      await db.query("insert into lots(customer_id,status,shipping_date) values($1,'paid',$2)",[c,TO]);
      await db.query('update envelope_orders set shipping_date=$2 where id=$1',[order,FROM]);
      await db.query("update envelope_orders set status='paid' where id=$1",[order]);
      assert.deepEqual(await active(db,c),[{day:FROM,status:'due'},{day:TO,status:'paid'}]);
      assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,FROM])).status,'due');
    }
  } finally { await db.close(); }
});

test('valor declarado exclui frete e conserva os centavos de todas as unidades', async () => {
  const db=await envelopeGrantFixture();
  try {
    if(correction.trim()) {
      const start=correction.indexOf('create or replace function public.open_envelope_unit(');
      await db.exec(correction.slice(start,correction.indexOf('revoke all on function public.open_envelope_unit',start)));
    }
    const c='cccccccc-cccc-cccc-cccc-cccccccccccc';
    for (const [quantity,total,expected] of [[1,7990,[59.9]],[3,10000,[26.67,26.67,26.66]]]) {
      const order=(await db.query("select create_envelope_order($1,gen_random_uuid(),'lendas',$2,'pack') id",[c,quantity])).rows[0].id;
      await db.query('update envelope_orders set amount_cents=$2 where id=$1',[order,total]);
      await db.query("select settle_envelope_payment(external_reference,$2,amount_cents::numeric/100,'paid',now()) from envelope_orders where id=$1",[order,'mp-'+order]);
      const units=(await db.query('select id from envelope_units where order_id=$1 order by sequence',[order])).rows;
      for(const u of units) await db.query('select open_envelope_unit($1,$2,1000,2000)',[c,u.id]);
      const values=(await db.query(`select p.shipping_declared_value::float value from envelope_units u
        join logistics_pending p on p.id=u.logistics_id where u.order_id=$1 order by u.sequence`,[order])).rows.map(r=>r.value);
      assert.deepEqual(values,expected);
      assert.equal(values.reduce((sum,v)=>sum+Math.round(v*100),0),total-2000);
    }
    // O pacote prêmio continua sem valor e reutiliza o PEN existente.
    const grant=(await db.query(`select grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2099-11-17','Prêmio sem cobrança',
      'dddddddd-dddd-dddd-dddd-dddddddddddd') id`)).rows[0].id;
    const before=(await db.query('select count(*)::int n from logistics_pending')).rows[0].n;
    for(const u of (await db.query('select id from envelope_units where order_id=$1',[grant])).rows) {
      await db.query("select open_envelope_unit('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',$1,1000,2000)",[u.id]);
      await db.query("select open_envelope_unit('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',$1,1000,2000)",[u.id]);
    }
    assert.equal((await db.query('select count(*)::int n from logistics_pending')).rows[0].n,before);
    assert.equal(Number((await db.query("select shipping_declared_value from logistics_pending where id='dddddddd-dddd-dddd-dddd-dddddddddddd'")).rows[0].shipping_declared_value),0);
  } finally {await db.close();}
});

test('crédito legado acumula sem item anterior e comprovante transferido não libera duas datas',async()=>{
  const {db,customer,scalar}=await fixture();
  try {
    const legacy=await customer();
    await db.query(`insert into store_orders(customer_id,payment_status,freight_amount,shipping_date,paid_at)
      values($1,'paid',20,$2,now())`,[legacy,FROM]);
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[legacy,TO])).status,'paid');
    assert.equal((await scalar("select freight_unified_quote($1,$2::date-7)",[legacy,FROM])).status,'due');
    const c=await customer();
    const prizes=(await db.query(`insert into logistics_pending(customer_id,code,source_kind,shipping_date)
      values($1,'R3','raffle',$2),($1,'R4','raffle',$2) returning id`,[c,FROM])).rows;
    await db.exec("select set_config('test.staff','true',false)");
    await db.query('select record_external_freight_payment($1,$2,$3)',[c,FROM,'Frete pago por fora']);
    await change(db,{issues:[prizes[0].id]});
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,TO])).status,'due');
    await change(db,{issues:[prizes[1].id]});
    assert.deepEqual(await active(db,c),[{day:TO,status:'paid'}]);
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,FROM])).status,'due');
    assert.equal((await scalar('select freight_unified_quote($1,$2)',[c,TO])).status,'paid');
    // Reaplicar o SQL corretivo é idempotente e não altera os dados existentes.
    const before=await active(db,c);await db.exec(correction);assert.deepEqual(await active(db,c),before);
  } finally {await db.close();}
});
