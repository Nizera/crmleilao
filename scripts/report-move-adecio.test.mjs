import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Adécio Winter (07/12/2026): prêmio de rifa elegível, vinculado a etiqueta
// liberada e sem movimento, falhava com erro genérico. Causa: a
// pré-validação de move_report_items_to_boxes (security invoker) lê
// raffle_awards, sem SELECT para authenticated -> 42501.
test('SQL: movimentar prêmio de rifa elegível sem grant em raffle_awards', async () => {
  const db = new PGlite();
  const id = () => crypto.randomUUID();
  const scalar = async (q, args = []) => Object.values((await db.query(q, args)).rows[0])[0];
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table lots(id uuid primary key, customer_id uuid, code text, title text,
        status text, moved_at timestamptz);
      create table logistics_pending(id uuid primary key, customer_id uuid, code text,
        title text, reason text, source_kind text, shipping_declared_value numeric default 0,
        moved_at timestamptz, shipment_id uuid, cancelled_at timestamptz);
      create table envelope_orders(id uuid primary key, status text);
      create table envelope_units(logistics_id uuid, order_id uuid);
      create table raffle_orders(id uuid primary key, status text);
      create table raffle_awards(id uuid primary key default gen_random_uuid(),
        logistics_id uuid, order_id uuid);
      create function public.has_staff_write() returns boolean
        language sql stable set search_path='' as $$
          select coalesce(current_setting('test.staff', true), 'true') <> 'false' $$;
      create function public.move_lots_to_customer_boxes(uuid[]) returns integer
        language sql set search_path='' as $$ select 0 $$;
      create function public.box_raffle_award(p_issue uuid, p_value numeric) returns void
        language plpgsql security definer set search_path='' as $$
        begin
          update public.logistics_pending set moved_at=coalesce(moved_at,now()) where id=p_issue;
        end $$;
      create function public.handle_envelope_logistics(uuid,text,date) returns void
        language plpgsql security definer set search_path='' as $$ begin end $$;
      create function public.handle_logistics_pending(uuid,text,date) returns void
        language plpgsql security definer set search_path='' as $$ begin end $$;
      grant select on lots, logistics_pending, envelope_orders, envelope_units, raffle_orders
        to authenticated;
      -- Sem grant em raffle_awards, igual à produção.
    `);

    const customer = id(), shipment = id();
    const moved1 = id(), moved2 = id(), eligible = id();
    const raffleOrder = id();
    await db.query("insert into raffle_orders values($1,'paid')", [raffleOrder]);
    const items = [
      [moved1, 'PEN-5E0CC16DE7', 'ÁLBUM PRATA COM DISPENSER LACRADO', '2026-12-07T12:59:48Z'],
      [moved2, 'PEN-CBAA146844', 'PACOTE 2010', '2026-12-07T12:59:48Z'],
      [eligible, 'PEN-FF762C5014', 'PACOTE BUGADO', null],
    ];
    for (const [item, code, title, movedAt] of items) {
      await db.query(
        "insert into logistics_pending(id,customer_id,code,title,reason,source_kind,moved_at,shipment_id) values($1,$2,$3,$4,'Rifa','raffle',$5,$6)",
        [item, customer, code, title, movedAt, shipment]);
      await db.query('insert into raffle_awards(logistics_id,order_id) values($1,$2)', [item, raffleOrder]);
    }
    // Vizinho bloqueado: pacotinho sem compra paga vinculada.
    const blocked = id();
    await db.query(
      "insert into logistics_pending(id,customer_id,code,title,reason,source_kind) values($1,$2,'PEN-BLOQUEADO','Sem pagamento','Sorteio','envelope')",
      [blocked, customer]);

    await db.exec(fs.readFileSync(
      'supabase/migrations/20261207202000_report_move_eligibility.sql', 'utf8'));

    // Reproduz o erro de produção como authenticated (invoker sem grant).
    await db.exec('set role authenticated');
    await assert.rejects(
      db.query('select public.move_report_items_to_boxes($1::uuid[],$2::uuid[])', [[], [eligible]]),
      /permission denied for table raffle_awards/);
    await db.exec('reset role');
    assert.equal(await scalar('select moved_at from logistics_pending where id=$1', [eligible]), null,
      'erro não movimentou o item');

    await db.exec(fs.readFileSync(
      'supabase/migrations/20261207203100_report_move_security_definer.sql', 'utf8'));

    // Elegível movimenta; já movimentados não contam de novo.
    await db.exec('set role authenticated');
    const result = (await db.query(
      'select public.move_report_items_to_boxes($1::uuid[],$2::uuid[]) r',
      [[], [moved1, moved2, eligible]])).rows[0].r;
    assert.equal(result.moved, 1);
    await db.exec('reset role');
    assert.notEqual(await scalar('select moved_at from logistics_pending where id=$1', [eligible]), null);

    // Isolamento preservado: item sem pagamento bloqueia com motivo
    // específico e nenhum vizinho é alterado.
    const neighbour = id();
    await db.query(
      "insert into logistics_pending(id,customer_id,code,title,reason,source_kind) values($1,$2,'PEN-VIZINHO','Vizinho','Rifa','raffle')",
      [neighbour, customer]);
    await db.query('insert into raffle_awards(logistics_id,order_id) values($1,$2)', [neighbour, raffleOrder]);
    await db.exec('set role authenticated');
    await assert.rejects(
      db.query('select public.move_report_items_to_boxes($1::uuid[],$2::uuid[])', [[], [neighbour, blocked]]),
      /PEN-BLOQUEADO.*não tem compra paga vinculada/);
    await db.exec('reset role');
    assert.equal(await scalar('select moved_at from logistics_pending where id=$1', [neighbour]), null,
      'vizinho intacto após bloqueio');

    // Sem staff, continua negado mesmo como security definer.
    await db.exec("set role authenticated; select set_config('test.staff','false',false)");
    await assert.rejects(
      db.query('select public.move_report_items_to_boxes($1::uuid[],$2::uuid[])', [[], [neighbour]]),
      /Acesso negado/);
    await db.exec("reset role; select set_config('test.staff','true',false)");
    assert.equal(await scalar('select moved_at from logistics_pending where id=$1', [neighbour]), null);
  } finally {
    await db.close();
  }
});
