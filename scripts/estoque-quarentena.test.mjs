import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Estoque com etiqueta por unidade e quarentena de 48h (migração
// 20261229110000, desenho aprovado pelo Daniel em 2026-12-29):
// baixa só no pagamento, cancelamento quarentena 48h, recuperação
// atômica, prioridade da programação nova, histórico imutável e
// equivalência da transição (disponível igual antes/depois).
test('quarentena 48h: todas as hipóteses e equivalência da transição', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create function is_admin() returns boolean language sql as $$select true$$;
      create table customers(id uuid primary key default gen_random_uuid(), name text);
      create table lots(
        id uuid primary key default gen_random_uuid(), customer_id uuid references customers(id),
        title text, status text not null default 'pending_payment',
        paid_at timestamptz, shipped_at timestamptz, payment_expired_at timestamptz,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now());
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
        catalogo_ids uuid[] not null default '{}', crm_lot_id uuid references lots(id),
        execution_status text not null default 'scheduled', leader_cents integer,
        closed_at timestamptz, updated_at timestamptz not null default now());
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

    const item = async (codigo, qty) => {
      const { rows } = await db.query(
        `insert into catalogo_figurinhas(formato,codigo,nome) values('prizm',$1,$2) returning id`,
        [codigo, `Item ${codigo}`]);
      await db.query('insert into catalogo_estoque(catalogo_id,qty_on_hand) values($1,$2)', [rows[0].id, qty]);
      return rows[0].id;
    };
    const cliente = async nome => (await db.query(
      'insert into customers(name) values($1) returning id', [nome])).rows[0].id;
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
    // Arremate: fecha o lote da programação e cria o lote do cliente ligado.
    const arrematar = async (programLotId, customerId) => {
      const crm = (await db.query(
        `insert into lots(customer_id,title,status) values($1,'Lote','pending_payment') returning id`,
        [customerId])).rows[0].id;
      await db.query('update auction_program_lots set crm_lot_id=$1 where id=$2', [crm, programLotId]);
      await db.query(
        `update auction_program_lots set execution_status='closed', leader_cents=2000, closed_at=now() where id=$1`,
        [programLotId]);
      return crm;
    };
    const setStatus = (crm, status, extra = '') =>
      db.query(`update lots set status=$1 ${extra} where id=$2`, [status, crm]);

    // ---- Transição: estado antigo (baixa no arremate) -------------------
    // Item T1 saldo 2: 1 unidade arrematada aguardando (já baixada na regra
    // antiga -> saldo gravado 1), 1 reservada em programação ativa.
    const t1 = await item('T1', 2);
    const cliA = await cliente('A');
    const loteT1a = lot({ catalogoIds: [t1] });
    await save(prog(1), 0, [loteT1a]);
    const crmT1 = await arrematar(loteT1a.id, cliA); // regra antiga: baixa -> saldo 1
    const loteT1b = lot({ catalogoIds: [t1] });
    await save(prog(2), 0, [loteT1b]); // reserva a outra unidade
    const antes = (await db.query('select * from catalogo_reservas(array[$1]::uuid[])', [t1])).rows[0];
    assert.deepEqual([antes.qty_on_hand, antes.qty_reservado, antes.qty_disponivel], [1, 1, 0]);

    await db.exec(await readFile('supabase/migrations/20261229110000_estoque_quarentena_48h.sql', 'utf8'));
    const reserva = async id => (await db.query('select * from catalogo_reservas(array[$1]::uuid[])', [id])).rows[0];
    const depois = await reserva(t1);
    // Equivalência: disponível igual; saldo volta +1 e vira comprometido.
    assert.equal(depois.qty_disponivel, antes.qty_disponivel);
    assert.deepEqual(
      [depois.qty_on_hand, depois.qty_reservado, depois.qty_comprometido, depois.qty_quarentena],
      [2, 1, 1, 0]);

    // Pagamento do lote da transição baixa uma única vez.
    await setStatus(crmT1, 'paid');
    assert.deepEqual(
      (({ qty_on_hand, qty_comprometido, qty_disponivel }) => [qty_on_hand, qty_comprometido, qty_disponivel])(await reserva(t1)),
      [1, 0, 0]); // sobra a reservada da prog. 2

    // ---- Caminho normal + quarentena ------------------------------------
    const q1 = await item('Q1', 1);
    const cliB = await cliente('B');
    const loteQ1 = lot({ catalogoIds: [q1] });
    await save(prog(3), 0, [loteQ1]);
    const crmQ1 = await arrematar(loteQ1.id, cliB);
    // Arremate NÃO baixa mais: saldo 1, comprometido 1, disponível 0.
    assert.deepEqual(
      (({ qty_on_hand, qty_comprometido, qty_disponivel }) => [qty_on_hand, qty_comprometido, qty_disponivel])(await reserva(q1)),
      [1, 1, 0]);
    // Sincronizar o encerramento de novo não duplica etiqueta.
    await db.query(`update auction_program_lots set execution_status='closed', leader_cents=2000 where id=$1`, [loteQ1.id]);
    assert.equal((await db.query('select count(*)::int n from catalogo_etiquetas where crm_lot_id=$1', [crmQ1])).rows[0].n, 1);
    // Não programa a mesma unidade enquanto aguarda pagamento.
    await assert.rejects(save(prog(4), 0, [lot({ catalogoIds: [q1] })]), /Estoque insuficiente/);

    // Expirou sem pagar: quarentena 48h, continua indisponível.
    await setStatus(crmQ1, 'cancelled', ', payment_expired_at=now()');
    const emQuarentena = await reserva(q1);
    assert.deepEqual([emQuarentena.qty_comprometido, emQuarentena.qty_quarentena, emQuarentena.qty_disponivel], [0, 1, 0]);
    await assert.rejects(save(prog(4), 0, [lot({ catalogoIds: [q1] })]), /quarentena de 48h/);
    const etiqueta = (await db.query('select * from catalogo_etiquetas where crm_lot_id=$1', [crmQ1])).rows[0];
    assert.equal(etiqueta.estado, 'quarentena');
    const horas = (new Date(etiqueta.quarentena_ate) - Date.now()) / 3600000;
    assert.ok(horas > 47.9 && horas <= 48, `quarentena ~48h, veio ${horas}`);

    // Pagou dentro da quarentena (recupera + paga): baixa definitiva.
    await setStatus(crmQ1, 'pending_payment');
    assert.equal((await reserva(q1)).qty_comprometido, 1);
    await setStatus(crmQ1, 'paid');
    assert.deepEqual(
      (({ qty_on_hand, qty_comprometido, qty_disponivel }) => [qty_on_hand, qty_comprometido, qty_disponivel])(await reserva(q1)),
      [0, 0, 0]);

    // ---- Quarentena vencida + reprogramada: prioridade da nova ----------
    const q2 = await item('Q2', 1);
    const cliC = await cliente('C'); const cliD = await cliente('D');
    const loteQ2 = lot({ catalogoIds: [q2] });
    await save(prog(5), 0, [loteQ2]);
    const crmQ2 = await arrematar(loteQ2.id, cliC);
    await setStatus(crmQ2, 'cancelled', ', payment_expired_at=now()');
    // Relógio anda: quarentena vence.
    await db.query(`update catalogo_etiquetas set quarentena_ate=now()-interval '1 hour' where crm_lot_id=$1`, [crmQ2]);
    assert.equal((await reserva(q2)).qty_disponivel, 1); // voltou para disponível
    // Reprograma e outro arremata.
    const loteQ2b = lot({ catalogoIds: [q2] });
    await save(prog(6), 0, [loteQ2b]);
    const crmQ2b = await arrematar(loteQ2b.id, cliD);
    // Cliente antigo paga tarde: recusado inteiro, nada muda.
    await assert.rejects(setStatus(crmQ2, 'pending_payment'), /programação nova tem prioridade/);
    await assert.rejects(setStatus(crmQ2, 'paid'), /programação nova tem prioridade/);
    assert.equal((await db.query('select status from lots where id=$1', [crmQ2])).rows[0].status, 'cancelled');
    assert.equal((await reserva(q2)).qty_comprometido, 1); // do novo arrematante
    // Novo também não paga e cancela: quarentena é do novo, antigo não ressuscita.
    await setStatus(crmQ2b, 'cancelled', ', payment_expired_at=now()');
    await assert.rejects(setStatus(crmQ2, 'pending_payment'), /prioridade/);

    // ---- Quarentena vencida + unidade livre: recupera atomicamente ------
    const q3 = await item('Q3', 1);
    const loteQ3 = lot({ catalogoIds: [q3] });
    await save(prog(7), 0, [loteQ3]);
    const crmQ3 = await arrematar(loteQ3.id, cliC);
    await setStatus(crmQ3, 'cancelled', ', payment_expired_at=now()');
    await db.query(`update catalogo_etiquetas set quarentena_ate=now()-interval '1 hour' where crm_lot_id=$1`, [crmQ3]);
    await setStatus(crmQ3, 'pending_payment'); // livre: recupera
    assert.equal((await reserva(q3)).qty_comprometido, 1);
    await setStatus(crmQ3, 'paid');
    assert.equal((await reserva(q3)).qty_on_hand, 0);

    // ---- Dupla do mesmo item: 2 etiquetas, tudo ou nada -----------------
    const q4 = await item('Q4', 2);
    const loteQ4 = lot({ catalogoIds: [q4, q4] });
    await save(prog(8), 0, [loteQ4]);
    assert.equal((await reserva(q4)).qty_reservado, 2);
    const crmQ4 = await arrematar(loteQ4.id, cliB);
    assert.equal((await reserva(q4)).qty_comprometido, 2);
    await setStatus(crmQ4, 'cancelled', ', payment_expired_at=now()');
    await db.query(`update catalogo_etiquetas set quarentena_ate=now()-interval '1 hour' where crm_lot_id=$1`, [crmQ4]);
    // Uma unidade é reprogramada; recuperar a dupla inteira é recusado.
    const loteQ4b = lot({ catalogoIds: [q4] });
    await save(prog(9), 0, [loteQ4b]);
    await assert.rejects(setStatus(crmQ4, 'pending_payment'), /prioridade/);

    // ---- Estorno: antes de postar quarentena; postado não volta ---------
    const q5 = await item('Q5', 1);
    const loteQ5 = lot({ catalogoIds: [q5] });
    await save(prog(10), 0, [loteQ5]);
    const crmQ5 = await arrematar(loteQ5.id, cliD);
    await setStatus(crmQ5, 'paid');
    assert.equal((await reserva(q5)).qty_on_hand, 0);
    await setStatus(crmQ5, 'cancelled'); // estorno, caixa não saiu
    assert.deepEqual(
      (({ qty_on_hand, qty_quarentena, qty_disponivel }) => [qty_on_hand, qty_quarentena, qty_disponivel])(await reserva(q5)),
      [1, 1, 0]);

    const q6 = await item('Q6', 1);
    const loteQ6 = lot({ catalogoIds: [q6] });
    await save(prog(11), 0, [loteQ6]);
    const crmQ6 = await arrematar(loteQ6.id, cliD);
    await setStatus(crmQ6, 'paid');
    await setStatus(crmQ6, 'shipped', ', shipped_at=now()');
    await setStatus(crmQ6, 'cancelled'); // estorno postado
    assert.equal((await reserva(q6)).qty_on_hand, 0); // não voltou
    const alertas = (await db.query(`select * from catalogo_alertas_estoque()`)).rows;
    assert.ok(alertas.some(a => a.tipo === 'estorno_postado' && a.crm_lot_id === crmQ6));
    await assert.rejects(setStatus(crmQ6, 'pending_payment'), /já saiu do estoque/);

    // ---- Sem arremate libera sem quarentena; ajuste manual com trava ----
    const q7 = await item('Q7', 1);
    const loteQ7 = lot({ catalogoIds: [q7] });
    await save(prog(12), 0, [loteQ7]);
    await db.query(`update auction_program_lots set execution_status='closed', leader_cents=null, closed_at=now() where id=$1`, [loteQ7.id]);
    assert.deepEqual(
      (({ qty_on_hand, qty_quarentena, qty_disponivel }) => [qty_on_hand, qty_quarentena, qty_disponivel])(await reserva(q7)),
      [1, 0, 1]);
    await assert.rejects(
      db.query('select catalogo_ajustar_estoque($1,-1,$2,$3)', [q5, 'teste', 'daniel']),
      /abaixo do ocupado/);
    await db.query('select catalogo_ajustar_estoque($1,2,$2,$3)', [q7, 'chegou reposição', 'daniel']);
    assert.equal((await reserva(q7)).qty_on_hand, 3);

    // ---- Histórico imutável e completo ----------------------------------
    const movs = (await db.query(
      'select tipo from catalogo_movimentacoes where catalogo_id=$1 order by id', [q1])).rows.map(r => r.tipo);
    assert.deepEqual(movs, ['comprometida_arremate', 'inicio_quarentena', 'recuperada', 'baixa_pagamento']);
    await assert.rejects(
      db.query(`update catalogo_movimentacoes set tipo='x' where catalogo_id=$1`, [q1]),
      /não pode ser alterado/);
    await assert.rejects(
      db.query('delete from catalogo_movimentacoes where catalogo_id=$1', [q1]),
      /não pode ser alterado/);
    const ajuste = (await db.query(
      `select actor, detalhe from catalogo_movimentacoes where catalogo_id=$1 and tipo='ajuste_manual'`, [q7])).rows[0];
    assert.equal(ajuste.actor, 'daniel');
    assert.equal(ajuste.detalhe.motivo, 'chegou reposição');
  } finally { await db.close(); }
});
