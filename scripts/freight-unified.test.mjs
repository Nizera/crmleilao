import test from 'node:test';
import assert from 'node:assert/strict';
import { freightFixture as fixture } from './helpers/freight-unified-fixture.mjs';

test('rifa primeiro: pacote embute o frete e as demais modalidades não cobram', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  await db.query(`insert into logistics_pending(customer_id,source_kind,shipping_date,created_at)
    values($1,'raffle','2026-12-15','2026-12-08T12:00:00Z')`, [c]);
  assert.equal((await obligation(c)).status, 'due');
  assert.equal((await obligation(c)).origin_modality, 'raffle');
  const quote = JSON.parse(await scalar(
    `select envelope_freight_quote($1,'2026-12-15')::text`, [c]));
  assert.equal(quote.status, 'due');
  const order = await scalar(
    `select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  assert.equal(await scalar(`select amount_cents from envelope_orders where id=$1`, [order]), 7990);
  assert.equal(await scalar(`select freight_cents from envelope_orders where id=$1`, [order]), 2000);
  assert.equal((await obligation(c)).status, 'reserved');
  assert.equal((await obligation(c)).reserved_modality, 'envelope');
  // Pix pendente reserva: loja e leilão não cobram de novo.
  assert.equal(JSON.parse(await scalar(`select store_freight_quote_for($1)::text`, [c])).status, 'awaiting');
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 0);
  await db.query(`update envelope_orders set status='paid',paid_at=now() where id=$1`, [order]);
  assert.equal((await obligation(c)).status, 'paid');
  assert.equal((await obligation(c)).paid_modality, 'envelope');
  assert.equal(JSON.parse(await scalar(`select store_freight_quote_for($1)::text`, [c])).status, 'paid');
  // Dashboard pacotinhos: frete separado do bruto.
  const dash = JSON.parse(await scalar(
    `select envelope_dashboard_window(now()-interval '1 day',now()+interval '1 day')::text`));
  assert.equal(dash.gross_cents, 5990);
  assert.equal(dash.freight_cents, 2000);
  await db.close();
});

test('leilão primeiro: frete na cobrança libera rifa/pacotinho/loja', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  const lot = await scalar(`insert into lots(customer_id,status,shipping_date,auction_date)
    values($1,'pending_payment','2026-12-15','2026-12-10') returning id`, [c]);
  assert.equal(await scalar(`select freight_amount::int from get_due_freight_periods($1)`, [c]), 20);
  const charge = await scalar(`insert into charges(customer_id) values($1) returning id`, [c]);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 20);
  assert.equal((await obligation(c)).reserved_modality, 'auction');
  await db.query(`update charges set status='approved',paid_at=now() where id=$1`, [charge]);
  assert.equal((await obligation(c)).paid_modality, 'auction');
  await db.query(`insert into logistics_pending(customer_id,source_kind,shipping_date,created_at)
    values($1,'raffle','2026-12-15','2026-12-08T12:00:00Z')`, [c]);
  assert.equal(JSON.parse(await scalar(
    `select envelope_freight_quote($1,'2026-12-15')::text`, [c])).status, 'paid');
  const order = await scalar(
    `select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  assert.equal(await scalar(`select amount_cents from envelope_orders where id=$1`, [order]), 5990);
  await db.close();
});

test('loja primeiro: reserva bloqueia duplicidade e expiração reabre', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  const store = await scalar(`insert into store_orders(customer_id,payment_status,freight_amount,shipping_date)
    values($1,'pending',20,'2026-12-15') returning id`, [c]);
  assert.equal((await obligation(c)).status, 'reserved');
  assert.equal((await obligation(c)).reserved_modality, 'store');
  assert.equal(JSON.parse(await scalar(
    `select envelope_freight_quote($1,'2026-12-15')::text`, [c])).status, 'existing');
  await db.query(`update store_orders set payment_status='cancelled' where id=$1`, [store]);
  assert.equal((await obligation(c)).status, 'due');
  const order = await scalar(
    `select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  assert.equal(await scalar(`select freight_cents from envelope_orders where id=$1`, [order]), 2000);
  await db.close();
});

test('rifa sozinha: Pix avulso, etiqueta bloqueada até pagar, card da rifa', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  await db.query(`insert into logistics_pending(customer_id,source_kind,shipping_date,created_at)
    values($1,'raffle','2026-12-15','2026-12-08T12:00:00Z')`, [c]);
  const shipment = await scalar(`insert into shipments(customer_id,batch_date)
    values($1,'2026-12-15') returning id`, [c]);
  await assert.rejects(db.query(`select claim_shipment_freight($1)`, [shipment]),
    /ainda não foi pago/);
  assert.equal(await scalar(
    `select status from shipping_freight_states(array[$1]::uuid[],'2026-12-15')`, [c]), 'due');
  // Pix avulso pela cobrança existente, sem lotes.
  assert.equal(await scalar(`select freight_amount::int from get_due_freight_periods($1)`, [c]), 20);
  const charge = await scalar(`insert into charges(customer_id) values($1) returning id`, [c]);
  assert.equal(await scalar(`select reserve_charge_freights($1,'{}'::uuid[])::int`, [charge]), 20);
  assert.equal((await obligation(c)).reserved_modality, 'raffle');
  await db.query(`update charges set status='approved',paid_at=now() where id=$1`, [charge]);
  assert.equal((await obligation(c)).paid_modality, 'raffle');
  await db.query(`select claim_shipment_freight($1)`, [shipment]);
  assert.equal(await scalar(`select freight_payer from shipments where id=$1`, [shipment]), 'customer');
  const dash = JSON.parse(await scalar(
    `select raffle_freight_dashboard(now()-interval '1 day',now()+interval '1 day')::text`));
  assert.equal(dash.freight_cents, 2000);
  await db.close();
});

test('reposição/pré-corte empresa; prêmio pós-corte não; adiamento move obrigação', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  const shipment = await scalar(`insert into shipments(customer_id,batch_date)
    values($1,'2026-12-15') returning id`, [c]);
  await db.query(`insert into logistics_pending(customer_id,source_kind,shipping_date,shipment_id,created_at)
    values($1,'replacement','2026-12-15',$2,'2026-12-08T12:00:00Z')`, [c, shipment]);
  assert.equal(await scalar(`select is_company_prize_package($1)`, [shipment]), true);
  const prize = await scalar(`insert into logistics_pending(customer_id,source_kind,shipping_date,shipment_id,created_at)
    values($1,'raffle','2026-12-15',$2,'2026-12-08T12:00:00Z') returning id`, [c, shipment]);
  assert.equal(await scalar(`select is_company_prize_package($1)`, [shipment]), false);
  await db.query(`update logistics_pending set shipping_date='2026-12-22',shipment_id=null where id=$1`, [prize]);
  assert.equal((await obligation(c)).shipping_date, '2026-12-22');
  // Prêmio anterior ao corte não gera obrigação.
  const c2 = await customer();
  await db.query(`insert into logistics_pending(customer_id,source_kind,shipping_date,created_at)
    values($1,'raffle','2026-12-15','2026-12-06T12:00:00Z')`, [c2]);
  assert.equal(await scalar(
    `select count(*)::int from shipment_freight_obligations where customer_id=$1`, [c2]), 0);
  await db.close();
});

test('lote cancelado antes do pagamento: sem frete indevido, outras modalidades livres', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  const lot = await scalar(`insert into lots(customer_id,status,shipping_date,auction_date)
    values($1,'pending_payment','2026-12-15','2026-12-10') returning id`, [c]);
  // Cobrança gerada reserva o frete; cancelar o lote cancela o Pix junto
  // (lot-payment-guard) e a reserva não pode ficar travando o envio.
  const charge = await scalar(`insert into charges(customer_id) values($1) returning id`, [c]);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 20);
  assert.equal((await obligation(c)).status, 'reserved');
  await db.query(`update lots set status='cancelled' where id=$1`, [lot]);
  await db.query(`update charges set status='cancelled' where id=$1`, [charge]);
  // Sem lote ativo, leilão não cobra frete de novo.
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 0);
  // Outra modalidade cobra o frete dela uma vez, sem bloqueio da reserva morta.
  const order = await scalar(
    `select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  assert.equal(await scalar(`select freight_cents from envelope_orders where id=$1`, [order]), 2000);
  assert.equal((await obligation(c)).reserved_modality, 'envelope');
  // Lote cancelado sem nunca gerar cobrança: nenhuma obrigação nasce.
  const c2 = await customer();
  await db.query(`insert into lots(customer_id,status,shipping_date,auction_date)
    values($1,'cancelled','2026-12-15','2026-12-10')`, [c2]);
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c2]), 0);
  assert.equal(await scalar(
    `select count(*)::int from shipment_freight_obligations where customer_id=$1`, [c2]), 0);
  await db.close();
});

test('lote cancelado após frete pago: outro item do envio não paga de novo', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  const lot = await scalar(`insert into lots(customer_id,status,shipping_date,auction_date)
    values($1,'pending_payment','2026-12-15','2026-12-10') returning id`, [c]);
  const charge = await scalar(`insert into charges(customer_id) values($1) returning id`, [c]);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 20);
  await db.query(`update charges set status='approved',paid_at=now() where id=$1`, [charge]);
  await db.query(`update lots set status='paid',charge_id=$2 where id=$1`, [lot, charge]);
  assert.equal((await obligation(c)).status, 'paid');
  // Lote cancelado depois (ajuste/reembolso tratado à parte): o crédito de
  // frete pago continua valendo para o envio.
  await db.query(`update lots set status='cancelled' where id=$1`, [lot]);
  assert.equal((await obligation(c)).status, 'paid');
  assert.equal(JSON.parse(await scalar(
    `select envelope_freight_quote($1,'2026-12-15')::text`, [c])).status, 'paid');
  const order = await scalar(
    `select create_envelope_order($1,gen_random_uuid(),'lendas',1,'pack')`, [c]);
  assert.equal(await scalar(`select amount_cents from envelope_orders where id=$1`, [order]), 5990);
  assert.equal(await scalar(`select freight_cents from envelope_orders where id=$1`, [order]), 0);
  assert.equal(JSON.parse(await scalar(`select store_freight_quote_for($1)::text`, [c])).status, 'paid');
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 0);
  await db.close();
});

test('lote cancelado recuperado: volta aguardando pagamento sem duplicar frete', async () => {
  const { db, scalar, customer, obligation } = await fixture();
  const c = await customer();
  // Frete já pago em outra modalidade antes da recuperação.
  const store = await scalar(`insert into store_orders(customer_id,payment_status,freight_amount,shipping_date)
    values($1,'pending',20,'2026-12-15') returning id`, [c]);
  await db.query(`update store_orders set payment_status='paid',paid_at=now() where id=$1`, [store]);
  assert.equal((await obligation(c)).paid_modality, 'store');
  const lot = await scalar(`insert into lots(customer_id,status,shipping_date,auction_date)
    values($1,'cancelled','2026-12-15','2026-12-10') returning id`, [c]);
  // Recuperação (recover_cancelled_lots_batch): cancelled -> pending_payment.
  await db.query(`update lots set status='pending_payment' where id=$1`, [lot]);
  assert.equal(await scalar(`select count(*)::int from get_due_freight_periods($1)`, [c]), 0);
  const charge = await scalar(`insert into charges(customer_id) values($1) returning id`, [c]);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge, [lot]]), 0);
  assert.equal(await scalar(`select freight_amount::int from charges where id=$1`, [charge]), 0);
  // Sem frete pago antes: recuperado cobra uma vez só, mesmo gerando Pix de novo.
  const c2 = await customer();
  const lot2 = await scalar(`insert into lots(customer_id,status,shipping_date,auction_date)
    values($1,'cancelled','2026-12-15','2026-12-10') returning id`, [c2]);
  await db.query(`update lots set status='pending_payment' where id=$1`, [lot2]);
  const charge2 = await scalar(`insert into charges(customer_id) values($1) returning id`, [c2]);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge2, [lot2]]), 20);
  await db.query(`update charges set status='cancelled' where id=$1`, [charge2]);
  const charge3 = await scalar(`insert into charges(customer_id) values($1) returning id`, [c2]);
  assert.equal(await scalar(`select reserve_charge_freights($1,$2::uuid[])::int`, [charge3, [lot2]]), 20);
  assert.equal(await scalar(
    `select count(*)::int from shipment_freight_obligations
      where customer_id=$1 and status in('due','reserved','paid','company')`, [c2]), 1);
  await db.close();
});
