import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';

// Pacote prêmio: PEN replacement valor zero na separação + pacotes fechados
// em "Para abrir"/coleção, sem pedido pago, cobrança, frete ou segundo PEN
// ao abrir. Vizinho comprado continua igual.
const MIGRATION = 'supabase/migrations/20261210010000_premio_pacotinho_colecao.sql';

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.admin_profiles(id uuid primary key, role text);
    create table public.customers(id uuid primary key default gen_random_uuid(), name text);
    create table public.shipments(id uuid primary key default gen_random_uuid(), status text, tracking_code text);
    create table public.logistics_pending(
      id uuid primary key default gen_random_uuid(),
      code text not null unique default ('PEN-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
      customer_id uuid not null references public.customers(id),
      title text not null, quantity int not null default 1, reason text not null,
      shipping_date date not null, moved_at timestamptz, moved_by uuid,
      shipment_id uuid references public.shipments(id),
      cancelled_at timestamptz, cancelled_by uuid,
      created_by uuid references public.admin_profiles(id),
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      source_kind text not null default 'replacement'
        check(source_kind in ('replacement','raffle','envelope')),
      shipping_declared_value numeric not null default 0);
    create view public.logistics_pending_list as
      select p.*, c.name customer_name, null::text phone_e164,
        null::text shipment_code, null::text tracking_code,
        null::text shipment_status, 'open'::text state
      from public.logistics_pending p join public.customers c on c.id = p.customer_id;
    create view public.logistics_replacement_list with (security_invoker=true) as
      select l.* from public.logistics_pending_list l
      join public.logistics_pending p on p.id = l.id
      where p.source_kind = 'replacement';
    create table public.envelope_settings(id boolean primary key default true, enabled boolean default true, fee_percent numeric default 1);
    insert into public.envelope_settings values(true, true, 1);
    create table public.envelope_catalog(
      id text primary key, name text, price_cents int, image text,
      players jsonb, chances jsonb, active boolean default true, updated_at timestamptz default now());
    insert into public.envelope_catalog values
      ('lendas','Lendas',5990,'/l.png','["Messi","Cristiano Ronaldo"]','[45,35,14,6]',true,now()),
      ('estrelas','Estrelas',4490,'/e.png','["Salah","Wirtz"]','[50,33,12,5]',true,now());
    create table public.envelope_orders(
      id uuid primary key default gen_random_uuid(),
      code text not null unique default ('PAC-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
      customer_id uuid not null references public.customers(id),
      request_key uuid not null, kind text not null check(kind in ('pack','freight')),
      catalog_id text references public.envelope_catalog(id),
      quantity int not null check(quantity between 1 and 10),
      snapshot jsonb not null,
      amount_cents int not null constraint envelope_orders_amount_cents_check check(amount_cents > 0),
      fee_percent numeric not null, fee_cents int not null default 0,
      refunded_cents int not null default 0,
      status text not null default 'creating',
      external_reference text not null unique default ('pack_' || replace(gen_random_uuid()::text,'-','')),
      mp_order_id text, qr_code text, qr_code_base64 text, ticket_url text,
      expires_at timestamptz, shipping_date date not null,
      shipment_id uuid references public.shipments(id), paid_at timestamptz,
      created_at timestamptz not null default now(), pix_claimed_at timestamptz,
      freight_cents int not null default 0 check(freight_cents in (0,2000)),
      unique(customer_id, request_key));
    create table public.envelope_units(
      id uuid primary key default gen_random_uuid(),
      order_id uuid references public.envelope_orders(id),
      customer_id uuid not null references public.customers(id),
      sequence int not null, player text,
      rarity text check(rarity in ('Lilás','Bronze','Prata','Dourada')),
      opened_at timestamptz,
      logistics_id uuid unique references public.logistics_pending(id),
      created_at timestamptz not null default now(),
      unique(order_id, sequence),
      check((opened_at is null and player is null and rarity is null and logistics_id is null)
        or (opened_at is not null and player is not null and rarity is not null and logistics_id is not null)));
    create table public.envelope_events(
      id bigint generated always as identity primary key,
      order_id uuid references public.envelope_orders(id), actor_id uuid,
      event text not null, detail jsonb not null default '{}',
      created_at timestamptz not null default now());
    create function public.envelope_customer_access(uuid) returns jsonb
      language sql stable as $$ select '{"allowed":true,"sales_enabled":true}'::jsonb $$;
    create function public.shipping_date_for_received_date(date) returns date
      language sql stable as $$ select date '2026-12-15' $$;
    create function public.next_shipping_date(date) returns date
      language sql stable as $$ select date '2026-12-15' $$;
    create function public.freight_unified_quote(uuid,date) returns jsonb
      language sql stable as $$ select '{"status":"due","amount_cents":2000}'::jsonb $$;
    create function public.envelope_freight_quote(uuid,date) returns jsonb
      language sql stable as $$ select '{"status":"due","amount_cents":2000}'::jsonb $$;
    insert into public.admin_profiles values
      ('11111111-1111-1111-1111-111111111111','owner'),
      ('22222222-2222-2222-2222-222222222222','viewer');
    insert into public.customers(id,name) values
      ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Cleber Teste'),
      ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Julio Teste'),
      ('cccccccc-cccc-cccc-cccc-cccccccccccc','Comprador Teste');
    insert into public.logistics_pending(id,customer_id,code,title,quantity,reason,shipping_date,source_kind,shipping_declared_value)
    values ('dddddddd-dddd-dddd-dddd-dddddddddddd','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'PEN-F3A01A0839','Pacote Lendas',2,'Prêmio Top 1 leilão da noite 09/12/2026','2026-12-15','replacement',0);
  `);
  await db.exec(fs.readFileSync(MIGRATION, 'utf8'));
  return db;
}
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];

test('concessão vincula PEN existente: para abrir visível, zero financeiro, sem duplicar', async () => {
  const db = await fixture();
  try {
    const grant = await one(db, `select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111','e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1',
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15',
      'Prêmio Top 1 leilão da noite 09/12/2026','dddddddd-dddd-dddd-dddd-dddddddddddd') id`);
    const state = await one(db, `
      select
        (select count(*)::int from public.logistics_pending where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') pens,
        (select shipping_date::text from public.logistics_pending where code='PEN-F3A01A0839') pen_date,
        (select shipping_declared_value::float from public.logistics_pending where code='PEN-F3A01A0839') pen_value,
        (select count(*)::int from public.envelope_units u join public.envelope_orders o on o.id=u.order_id
          where u.customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and u.opened_at is null and o.status='paid') para_abrir,
        (select count(*)::int from public.envelope_units where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and opened_at is not null) abertas,
        (select amount_cents from public.envelope_orders where id=$1) amount,
        (select freight_cents from public.envelope_orders where id=$1) freight,
        (select count(*)::int from public.envelope_orders where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and (kind='freight' or freight_cents>0)) freight_orders,
        (select count(*)::int from public.envelope_events where order_id=$1 and event='admin_grant') audit`,
      [grant.id]);
    assert.deepEqual(state, { pens: 1, pen_date: '2026-12-15', pen_value: 0,
      para_abrir: 2, abertas: 0, amount: 0, freight: 0, freight_orders: 0, audit: 1 });

    // Idempotente: mesma chave e nova chave para o mesmo PEN.
    for (const req of ['e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1',
                       'e2e2e2e2-e2e2-e2e2-e2e2-e2e2e2e2e2e2']) {
      const again = await one(db, `select public.grant_envelope_packs(
        '11111111-1111-1111-1111-111111111111',$1,
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15',
        'Prêmio Top 1 leilão da noite 09/12/2026','dddddddd-dddd-dddd-dddd-dddddddddddd') id`, [req]);
      assert.equal(again.id, grant.id);
    }
    assert.equal((await one(db, `select count(*)::int n from public.envelope_units
      where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'`)).n, 2);

    // Abrir os dois revela na coleção reutilizando o PEN, sem segundo item.
    const units = (await db.query(`select id from public.envelope_units
      where order_id=$1 order by sequence`, [grant.id])).rows;
    for (const [i, unit] of units.entries()) {
      await db.query(`select public.open_envelope_unit(
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',$1,$2,$3)`,
        [unit.id, 1000 + i, 2000 + i]);
    }
    const opened = await one(db, `
      select (select count(*)::int from public.logistics_pending
                where customer_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') pens,
             (select count(*)::int from public.envelope_units u
                join public.envelope_orders o on o.id=u.order_id
                where u.order_id=$1 and u.opened_at is not null and u.player is not null
                  and u.logistics_id is null
                  and o.grant_logistics_id='dddddddd-dddd-dddd-dddd-dddddddddddd') colecao`,
      [grant.id]);
    assert.deepEqual(opened, { pens: 1, colecao: 2 });

    const stats = (await one(db, `select public.envelope_dashboard_window(
      now() - interval '1 day', now() + interval '1 day') s`)).s;
    assert.equal(stats.sold, 0); assert.equal(stats.orders, 0);
    assert.equal(stats.gross_cents, 0); assert.equal(stats.opened, 0);
    assert.deepEqual(stats.distribution, []);
  } finally { await db.close(); }
});

test('permissão, divergências e cliente inexistente são recusados sem criar nada', async () => {
  const db = await fixture();
  try {
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '22222222-2222-2222-2222-222222222222',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15','x',
      'dddddddd-dddd-dddd-dddd-dddddddddddd')`), /Acesso negado/);
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '99999999-9999-9999-9999-999999999999',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',2,'2026-12-15','x',
      'dddddddd-dddd-dddd-dddd-dddddddddddd')`), /Acesso negado/);
    // Quantidade divergente do PEN e cliente sem cadastro (não cria cadastro).
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','lendas',1,'2026-12-15','x',
      'dddddddd-dddd-dddd-dddd-dddddddddddd')`), /Confira o item/);
    await assert.rejects(db.query(`select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'ffffffff-ffff-ffff-ffff-ffffffffffff','desafiante',2,'2026-12-15','x',null)`),
      /Cliente não encontrado/);
    const privs = await one(db, `select
      has_function_privilege('anon','public.grant_envelope_packs(uuid,uuid,uuid,text,integer,date,text,uuid)','execute') anon,
      has_function_privilege('authenticated','public.grant_envelope_packs(uuid,uuid,uuid,text,integer,date,text,uuid)','execute') auth,
      has_function_privilege('service_role','public.grant_envelope_packs(uuid,uuid,uuid,text,integer,date,text,uuid)','execute') svc`);
    assert.deepEqual(privs, { anon: false, auth: false, svc: true });
    assert.equal((await one(db, 'select count(*)::int n from public.envelope_orders')).n, 0);
    assert.equal((await one(db, 'select count(*)::int n from public.customers')).n, 3);
  } finally { await db.close(); }
});

test('concessão nova cria PEN e pacotes juntos; prêmio não gera frete nem liquidação', async () => {
  const db = await fixture();
  try {
    const grant = await one(db, `select public.grant_envelope_packs(
      '11111111-1111-1111-1111-111111111111',gen_random_uuid(),
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','estrelas',2,'2026-12-15',
      'Prêmio Top 2 leilão da noite 09/12/2026',null) id`);
    const state = await one(db, `
      select (select count(*)::int from public.logistics_pending
                where customer_id='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
                  and source_kind='replacement' and quantity=2
                  and shipping_date='2026-12-15' and shipping_declared_value=0) pens,
             (select count(*)::int from public.envelope_units where order_id=$1 and opened_at is null) fechados`,
      [grant.id]);
    assert.deepEqual(state, { pens: 1, fechados: 2 });
    // Só prêmio fechado não habilita cobrança de frete dos pacotinhos.
    await assert.rejects(db.query(`select public.create_envelope_order(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',gen_random_uuid(),null,1,'freight')`),
      /Não há pacotinhos aguardando envio/);
    await assert.rejects(db.query(`select public.create_envelope_freight_order(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',gen_random_uuid(),'2026-12-15')`),
      /Não há pacotinhos aguardando envio nesta data/);
    const ref = (await one(db, 'select external_reference r from public.envelope_orders where id=$1', [grant.id])).r;
    assert.match(ref, /^grant_/);
    await assert.rejects(db.query(
      `select public.settle_envelope_payment($1,'mp-x',0,'refunded',now())`, [ref]),
      /Concessão gratuita não tem pagamento/);
  } finally { await db.close(); }
});

test('vizinho comprado: abrir cria PEN envelope com valor e conta no dashboard', async () => {
  const db = await fixture();
  try {
    const order = await one(db, `insert into public.envelope_orders(
        customer_id,request_key,kind,catalog_id,quantity,snapshot,amount_cents,
        fee_percent,status,shipping_date,paid_at)
      values('cccccccc-cccc-cccc-cccc-cccccccccccc',gen_random_uuid(),'pack','lendas',1,
        (select to_jsonb(c) from public.envelope_catalog c where c.id='lendas'),
        5990,1,'paid','2026-12-15',now()) returning id`);
    const unit = await one(db, `insert into public.envelope_units(order_id,customer_id,sequence)
      values($1,'cccccccc-cccc-cccc-cccc-cccccccccccc',1) returning id`, [order.id]);
    await db.query(`select public.open_envelope_unit(
      'cccccccc-cccc-cccc-cccc-cccccccccccc',$1,1000,2000)`, [unit.id]);
    const pen = await one(db, `select source_kind, shipping_declared_value::float v
      from public.logistics_pending
      where customer_id='cccccccc-cccc-cccc-cccc-cccccccccccc'`);
    assert.deepEqual(pen, { source_kind: 'envelope', v: 59.9 });
    const stats = (await one(db, `select public.envelope_dashboard_window(
      now() - interval '1 day', now() + interval '1 day') s`)).s;
    assert.equal(stats.sold, 1); assert.equal(stats.orders, 1);
    assert.equal(stats.gross_cents, 5990); assert.equal(stats.opened, 1);
  } finally { await db.close(); }
});

test('coleção/histórico: prêmio não vira compra nem card de frete', () => {
  const compile = path => ts.transpileModule(fs.readFileSync(path, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const ex = {};
  vm.runInNewContext(compile('src/lib/envelopes.ts'), { exports: ex });
  const grantUnit = { order: { code: 'PAC-X', status: 'paid', admin_grant_batch: 'b' },
    order_id: 'x', opened_at: '2026-12-10T12:00:00Z',
    logistics: { moved_at: null, shipment_id: null, shipping_date: '2026-12-15', cancelled_at: null } };
  assert.equal(ex.envelopeUnitOrigin(grantUnit), 'Pacote prêmio');
  assert.equal(ex.envelopeDelivery(grantUnit), 'A separar');
  const server = fs.readFileSync('src/lib/envelopes-server.ts', 'utf8');
  assert.ok(server.includes('.is("admin_grant_batch",null)'),
    'histórico de compras do cliente exclui concessão gratuita');
  assert.ok(server.includes('ready.some(unit => !unit.order?.admin_grant_batch)'),
    'pacote prêmio sozinho não dispara card de frete');
  const action = fs.readFileSync('src/app/actions/envelopes.ts', 'utf8');
  assert.ok(action.includes('grant_envelope_packs') && action.includes('profile.role === "viewer"'),
    'concessão pela equipe, viewer recusado');
});
