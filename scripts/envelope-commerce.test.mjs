import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { loadCommerceDb, migration } from './fixtures/commerce-db.mjs';

test('pacotinhos: compra, Pix idempotente, abertura única, declaração, frete, etiqueta e estorno', async () => {
  const db = new PGlite();
  try {
    await loadCommerceDb(db);
    const lotsMigration = await migration('0002_lots.sql');
    const dateFunction = lotsMigration.slice(lotsMigration.indexOf('create or replace function public.next_shipping_date'));
    await db.exec(dateFunction.slice(0, dateFunction.indexOf('$$;') + 3));
    for (const file of ['0050_external_prize_freight_release.sql', '0051_manual_shipment_declaration.sql', '0076_optional_logistics_separation.sql', '0077_mixed_prize_freight.sql', '0078_shipping_date_and_external_receipts.sql', '0080_company_prize_replacement_freight.sql']) await db.exec(await migration(file));
    await db.exec(await migration('0082_box_linked_logistics.sql'));
    await db.exec(`alter table public.lots add column if not exists voucher_amount numeric not null default 0;
      alter table public.lots alter column id set default gen_random_uuid();
      alter table public.shipments add column volume jsonb,add column address jsonb,add column sf_order_id text;
      insert into auth.users values('11111111-1111-4111-8111-111111111111');
      insert into public.admin_profiles values('11111111-1111-4111-8111-111111111111','owner');
      select set_config('test.actor','11111111-1111-4111-8111-111111111111',false),set_config('test.admin','true',false);`);
    await db.exec(await migration('20261124004346_optional_store_separation_for_shipping.sql'));
    await db.exec(await migration('20261116132639_individual_lot_freight_waivers.sql'));
    const voucherMigration = await migration('20261119194037_auction_vouchers.sql');
    const currentFreight = voucherMigration.slice(voucherMigration.indexOf('CREATE OR REPLACE FUNCTION public.get_due_freight_periods_before_checkout'));
    await db.exec(currentFreight.slice(0, currentFreight.indexOf('$function$;') + '$function$;'.length));
    await db.exec(await migration('20261201170000_envelope_commerce.sql'));
    await db.exec(await migration('20261201181000_envelope_shipping_queue.sql'));
    await db.exec(await migration('20261201182000_envelope_checkout_price.sql'));
    await db.exec(await migration('20261201183000_envelope_separation_independence.sql'));
    await db.exec(await migration('20261201184000_envelope_combined_freight.sql'));
    const sql = await fs.readFile('scripts/envelope-commerce-db.test.sql', 'utf8');
    await db.exec(sql);
    await db.exec(await fs.readFile('scripts/envelope-combined-db.test.sql','utf8'));
    await db.exec(await fs.readFile('scripts/envelope-zero-lot-db.test.sql','utf8'));
    await db.exec(await fs.readFile('supabase/releases/envelope_pilot_access.sql','utf8'));
    await db.exec(await fs.readFile('scripts/envelope-pilot-db.test.sql','utf8'));
    await db.exec(await fs.readFile('supabase/releases/envelope_final_hardening.sql','utf8'));
    await db.exec(await fs.readFile('scripts/envelope-final-db.test.sql','utf8'));
    await db.exec(await fs.readFile('supabase/releases/envelope_public_access.sql','utf8'));
    await db.exec(await fs.readFile('scripts/envelope-public-access-db.test.sql','utf8'));
    for (const file of ['20261204123310_fix_envelope_lilac_rarity_encoding.sql', '20261204135853_envelope_removed_test_payment_guard.sql', '20261204140844_restore_envelope_player_names_utf8.sql']) await db.exec(await migration(file));
    await db.exec(await fs.readFile('scripts/envelope-payment-gates-db.test.sql','utf8'));
    const { rows } = await db.query('select count(*)::int n from envelope_orders');
    assert.equal(rows[0].n, 0, 'transactional test leaves no real purchases');
    assert.equal((await db.query('select enabled from envelope_settings')).rows[0].enabled, false);
  } finally { await db.close(); }
});
