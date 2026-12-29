import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Reserva de estoque na programação (migração 20261227130000, regra da
// época; a quarentena de 48h da 20261229110000 muda a baixa para o
// pagamento e é provada em scripts/estoque-quarentena.test.mjs):
// item com saldo lançado reserva ao salvar e bloqueia exceder; item sem
// saldo lançado (Variedades) monta livre; remover/cancelar/encerrar sem
// venda libera; venda baixa o saldo uma única vez.
test('programação reserva saldo, bloqueia duplicar, libera e baixa na venda', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create function is_admin() returns boolean language sql as $$select true$$;
      create table auction_programs(
        id uuid primary key, title text not null, starts_at timestamptz not null,
        modality text not null default 'text', ends_at timestamptz,
        instance text, group_jid text, source text, external_id text, created_by text,
        status text not null default 'draft', revision integer not null default 1,
        updated_at timestamptz not null default now());
      create table auction_program_lots(
        id uuid primary key, program_id uuid not null references auction_programs(id),
        position integer not null, title text not null, description text not null default '',
        image_path text, image_paths text[] not null default '{}',
        start_cents integer not null, increment_cents integer not null,
        buy_now_cents integer, option_cents integer[], engine_lot_id text not null unique,
        catalogo_ids uuid[] not null default '{}',
        execution_status text not null default 'scheduled', leader_cents integer,
        updated_at timestamptz not null default now());
      create table auction_program_images(program_id uuid, path text, cleaned_at timestamptz);
      create table auction_program_commands(
        id uuid primary key default gen_random_uuid(), program_id uuid, revision integer,
        kind text, manifest jsonb);
      create table auction_program_audit(program_id uuid, actor text, action text, detail jsonb);
      create table catalogo_figurinhas(
        id uuid primary key default gen_random_uuid(), formato text not null, codigo text not null,
        nome text not null, selecao text not null default '', tipo text not null default 'base',
        imagem_url text, ativo boolean not null default true, unique(formato,codigo));
      create table catalogo_estoque(
        catalogo_id uuid primary key references catalogo_figurinhas(id),
        qty_on_hand integer not null default 0 check (qty_on_hand>=0),
        updated_at timestamptz not null default now());
    `);
    await db.exec(await readFile('supabase/migrations/20261226220000_variedades_programacao_embalagem.sql', 'utf8'));
    await db.exec(await readFile('supabase/migrations/20261227130000_reserva_estoque_programacao.sql', 'utf8'));

    const item = async (formato, codigo, qty) => {
      const { rows } = await db.query(
        `insert into catalogo_figurinhas(formato,codigo,nome) values($1,$2,$3) returning id`,
        [formato, codigo, `Item ${codigo}`]);
      await db.query('insert into catalogo_estoque(catalogo_id,qty_on_hand) values($1,$2)', [rows[0].id, qty]);
      return rows[0].id;
    };
    const prizm1 = await item('prizm', 'SCO10', 1);      // saldo 1, controlado
    const prizm2 = await item('prizm', 'SCO11', 2);      // saldo 2, controlado
    const gold1 = await item('gold_crumple', 'SCO10', 1);
    const variedade = await item('legends', 'VAR1', 0);  // sem saldo lançado
    // Migração marca controlado só quem já tinha saldo; lançamento novo também.
    const reserva = async id => (await db.query('select * from catalogo_reservas(array[$1]::uuid[])', [id])).rows[0];
    assert.deepEqual(
      [await reserva(prizm1), await reserva(variedade)].map(r => [r.qty_on_hand, r.qty_reservado, r.qty_disponivel, r.controlado]),
      [[1, 0, 1, true], [0, 0, 0, false]]);

    const header = { title: 'Teste', startsAt: '2099-12-04T20:00:00Z', instance: 'test', groupJid: '123@g.us', source: 'crm' };
    let seq = 0;
    const lot = (extra = {}) => ({
      id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
      title: `Lote ${seq}`, startCents: 500, incrementCents: 500, buyNowCents: null, imagePath: null, ...extra,
    });
    const save = async (pid, rev, lots) => (await db.query(
      'select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',
      [pid, rev, JSON.stringify(header), JSON.stringify(lots), false, 'admin'])).rows[0].result;
    const prog = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

    // 1) Salvar rascunho com o item reserva a única unidade (por código,
    //    como o seletor Prizm manda).
    const loteA = lot({ catalogoCodigos: [{ formato: 'prizm', codigo: 'SCO10' }] });
    await save(prog(1), 0, [loteA]);
    const gravado = (await db.query('select catalogo_ids from auction_program_lots where id=$1', [loteA.id])).rows[0];
    assert.deepEqual(gravado.catalogo_ids, [prizm1]);
    assert.equal((await reserva(prizm1)).qty_reservado, 1);
    assert.equal((await reserva(prizm1)).qty_disponivel, 0);
    // Gold de mesmo código é outro item: saldo próprio, sem reserva.
    assert.equal((await reserva(gold1)).qty_reservado, 0);

    // 2) Mesma unidade em outra programação ou em segundo lote: recusado.
    await assert.rejects(save(prog(2), 0, [lot({ catalogoIds: [prizm1] })]), /Estoque insuficiente para reservar SCO10/);
    await assert.rejects(
      save(prog(1), 1, [loteA, lot({ catalogoIds: [prizm1] })]), /Estoque insuficiente/);
    // A recusa não estraga o rascunho anterior (transação inteira volta).
    assert.equal((await db.query('select count(*)::int n from auction_program_lots where program_id=$1', [prog(1)])).rows[0].n, 1);
    assert.equal((await reserva(prizm1)).qty_reservado, 1);

    // 3) Re-salvar o mesmo rascunho sem mudar os lotes continua válido.
    await save(prog(1), 1, [loteA]);
    assert.equal((await reserva(prizm1)).qty_reservado, 1);

    // 4) Saldo 2 aceita dois lotes e recusa o terceiro.
    await save(prog(3), 0, [lot({ catalogoIds: [prizm2] }), lot({ catalogoIds: [prizm2] })]);
    assert.equal((await reserva(prizm2)).qty_reservado, 2);
    await assert.rejects(save(prog(4), 0, [lot({ catalogoIds: [prizm2] })]), /Estoque insuficiente/);

    // 5) Item sem saldo lançado monta livre, em vários lotes/programações.
    await save(prog(5), 0, [lot({ catalogoIds: [variedade] }), lot({ catalogoIds: [variedade] })]);
    await save(prog(6), 0, [lot({ catalogoIds: [variedade] })]);
    assert.equal((await reserva(variedade)).controlado, false);

    // 6) Remover o lote no salvamento libera a reserva.
    await save(prog(3), 1, []);
    assert.equal((await reserva(prizm2)).qty_reservado, 0);
    await save(prog(4), 0, [lot({ catalogoIds: [prizm2] })]); // agora cabe

    // 7) Cancelar a programação libera (lotes cancelados, como no cancelamento de rascunho).
    await db.query(`update auction_programs set status='cancelled' where id=$1`, [prog(4)]);
    await db.query(`update auction_program_lots set execution_status='cancelled' where program_id=$1`, [prog(4)]);
    assert.equal((await reserva(prizm2)).qty_reservado, 0);

    // 8) Encerrar SEM arrematante libera e não baixa saldo.
    await db.query(`update auction_program_lots set execution_status='closed', leader_cents=null where id=$1`, [loteA.id]);
    assert.equal((await reserva(prizm1)).qty_reservado, 0);
    assert.equal((await reserva(prizm1)).qty_on_hand, 1);

    // 9) Venda baixa o saldo uma única vez; repetir o fechamento não baixa de novo.
    const loteB = lot({ catalogoIds: [prizm1] });
    await save(prog(7), 0, [loteB]);
    assert.equal((await reserva(prizm1)).qty_reservado, 1);
    await db.query(`update auction_program_lots set execution_status='closed', leader_cents=2000 where id=$1`, [loteB.id]);
    assert.deepEqual(
      (({ qty_on_hand, qty_reservado, controlado }) => [qty_on_hand, qty_reservado, controlado])(await reserva(prizm1)),
      [0, 0, true]);
    await db.query(`update auction_program_lots set execution_status='closed', leader_cents=2000 where id=$1`, [loteB.id]);
    assert.equal((await reserva(prizm1)).qty_on_hand, 0);
    // Item controlado com saldo zerado pela venda não monta de novo sem lançar saldo.
    await assert.rejects(save(prog(8), 0, [lot({ catalogoIds: [prizm1] })]), /Estoque insuficiente/);

    // 10) Ajuste manual não reduz abaixo do reservado; lançar saldo em item
    //     livre o torna controlado e as referências montadas passam a contar.
    const loteC = lot({ catalogoIds: [prizm2] });
    await save(prog(9), 0, [loteC, lot({ catalogoIds: [prizm2] })]);
    await assert.rejects(
      db.query('update catalogo_estoque set qty_on_hand=1 where catalogo_id=$1', [prizm2]),
      /abaixo do reservado/);
    await db.query('update catalogo_estoque set qty_on_hand=1 where catalogo_id=$1', [variedade]);
    const varReserva = await reserva(variedade);
    assert.equal(varReserva.controlado, true);
    assert.equal(varReserva.qty_reservado, 3); // 2 lotes na prog. 5 + 1 na prog. 6
    await assert.rejects(save(prog(10), 0, [lot({ catalogoIds: [variedade] })]), /Estoque insuficiente/);

    // 11) Venda de item sem saldo lançado não deixa saldo negativo.
    const livre = await item('legends', 'VAR2', 0);
    const loteD = lot({ catalogoIds: [livre] });
    await save(prog(11), 0, [loteD]);
    await db.query(`update auction_program_lots set execution_status='closed', leader_cents=1500 where id=$1`, [loteD.id]);
    assert.equal((await reserva(livre)).qty_on_hand, 0);
  } finally { await db.close(); }
});
