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

// Correções pós-revisão da PR105, em banco descartável com harness fiel à
// produção: auth.uid() lê o claim sub, admin_profiles/is_admin/
// has_staff_write têm a semântica da 0009 (viewer lê, só owner/staff
// escreve; cliente sem admin_profiles não é admin) e catalogo_estoque
// nasce com os grants/policies pré-migração (escrita staff por policy),
// para a revogação da 20261229110000 ser o que barra a escrita direta.
// Nada aqui enfraquece produção: stub nenhum retorna true fixo.
test('PR105 correções: acesso, re-sync, vínculo tardio, exclusões, guard, truncate e expiração', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid$$;
      create table admin_profiles(
        id uuid primary key, name text,
        role text not null check (role in ('owner','staff','viewer')));
      create function is_admin() returns boolean language sql stable
        security definer set search_path='' as
        $$select exists(select 1 from public.admin_profiles where id=auth.uid())$$;
      create function has_staff_write() returns boolean language sql stable
        security definer set search_path='' as
        $$select exists(select 1 from public.admin_profiles
          where id=auth.uid() and role in ('owner','staff'))$$;
      grant execute on function is_admin(), has_staff_write() to anon, authenticated;
      create table customers(id uuid primary key default gen_random_uuid(), name text);
      create table lots(
        id uuid primary key default gen_random_uuid(), customer_id uuid references customers(id),
        title text, status text not null default 'pending_payment',
        code text, arremate_value integer not null default 0,
        payment_term_hours integer not null default 24,
        payment_due_at timestamptz, charge_id uuid, moved_at timestamptz,
        paid_at timestamptz, shipped_at timestamptz, payment_expired_at timestamptz,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      create table lot_items(lot_id uuid, applied boolean not null default false);
      create table shipments(id uuid primary key default gen_random_uuid(), status text);
      create table shipment_lots(lot_id uuid, shipment_id uuid);
      create table customer_notifications(
        customer_id uuid, kind text, title text, body text, href text,
        dedupe_key text unique);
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
    // Estado pré-migração em produção: default privileges do Supabase +
    // policies da 20261217160000 (select admin, insert/update staff).
    await db.exec(`
      alter table catalogo_estoque enable row level security;
      grant select, insert, update, delete, truncate on catalogo_estoque
        to authenticated;
      grant all on catalogo_estoque to service_role;
      create policy catalogo_estoque_select_admin on catalogo_estoque
        for select to authenticated using (is_admin());
      create policy catalogo_estoque_insert_staff on catalogo_estoque
        for insert to authenticated with check (has_staff_write());
      create policy catalogo_estoque_update_staff on catalogo_estoque
        for update to authenticated using (has_staff_write())
        with check (has_staff_write());
    `);
    await db.exec(await readFile('supabase/migrations/20261229110000_estoque_quarentena_48h.sql', 'utf8'));

    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    const reserva = id => one('select * from catalogo_reservas(array[$1]::uuid[])', [id]);
    const item = async (codigo, qty) => {
      const { id } = await one(
        `insert into catalogo_figurinhas(formato,codigo,nome) values('prizm',$1,$2) returning id`,
        [codigo, `Item ${codigo}`]);
      await db.query('insert into catalogo_estoque(catalogo_id,qty_on_hand) values($1,$2)', [id, qty]);
      return id;
    };
    const cliente = async nome => (await one(
      'insert into customers(name) values($1) returning id', [nome])).id;
    const header = { title: 'Teste', startsAt: '2099-12-04T20:00:00Z', instance: 'test', groupJid: '123@g.us', source: 'crm' };
    let seq = 0;
    const lot = (extra = {}) => ({
      id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
      title: `Lote ${seq}`, startCents: 500, incrementCents: 500, buyNowCents: null, imagePath: null, ...extra,
    });
    const save = async (pid, rev, lots) => (await one(
      'select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',
      [pid, rev, JSON.stringify(header), JSON.stringify(lots), false, 'admin'])).result;
    const prog = n => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
    const arrematar = async (programLotId, customerId) => {
      const crm = (await one(
        `insert into lots(customer_id,title,status) values($1,'Lote','pending_payment') returning id`,
        [customerId])).id;
      await db.query('update auction_program_lots set crm_lot_id=$1 where id=$2', [crm, programLotId]);
      await db.query(
        `update auction_program_lots set execution_status='closed', leader_cents=2000, closed_at=now() where id=$1`,
        [programLotId]);
      return crm;
    };
    const etiquetaDe = crm => one('select * from catalogo_etiquetas where crm_lot_id=$1', [crm]);
    // Roda como usuário logado de verdade: claim sub + role authenticated
    // (grants/RLS valem; SECURITY DEFINER decide por auth.uid()).
    const comoUsuario = async (uid, fn) => {
      await db.query(`select set_config('request.jwt.claim.sub',$1,false)`, [uid]);
      await db.exec('set role authenticated');
      try { return await fn(); } finally {
        await db.exec('reset role');
        await db.query(`select set_config('request.jwt.claim.sub','',false),
                               set_config('app.actor','',false)`);
      }
    };

    // ---- Cliente/viewer recusados; autor forjado ignorado ---------------
    const staff = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const viewer = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const clienteUid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; // sem admin_profiles
    await db.query(`insert into admin_profiles(id,name,role) values
      ($1,'Staff Teste','staff'),($2,'Viewer Teste','viewer')`, [staff, viewer]);
    const a1 = await item('A1', 3);
    const alertaId = (await one(
      `select catalogo_registrar_alerta('teste_acesso',$1,null,null,'alerta de teste') id`,
      [a1])).id;
    await comoUsuario(clienteUid, async () => {
      await assert.rejects(reserva(a1), /Sem acesso ao estoque/);
      await assert.rejects(db.query('select * from catalogo_alertas_estoque()'), /Sem acesso ao estoque/);
      await assert.rejects(
        db.query('select catalogo_ajustar_estoque($1,1,$2,$3)', [a1, 'x', 'forjado']),
        /Sem acesso ao estoque/);
      await assert.rejects(
        db.query(`select catalogo_registrar_alerta('forjado',$1,null,null,'x')`, [a1]),
        /Sem acesso ao estoque/);
      await assert.rejects(
        db.query('select catalogo_resolver_alerta($1)', [alertaId]), /Sem acesso ao estoque/);
      // Leitura direta também não vaza para cliente (RLS is_admin).
      assert.equal((await db.query('select * from catalogo_estoque where catalogo_id=$1', [a1])).rows.length, 0);
    });
    await comoUsuario(viewer, async () => {
      // Viewer lê (0009: enxerga tudo, só não escreve)...
      assert.equal((await reserva(a1)).qty_on_hand, 3);
      assert.ok((await db.query('select * from catalogo_alertas_estoque()')).rows
        .some(a => a.tipo === 'teste_acesso'));
      // ...mas não ajusta, não registra nem resolve alerta.
      await assert.rejects(
        db.query('select catalogo_ajustar_estoque($1,1,$2,$3)', [a1, 'x', 'forjado']),
        /Sem acesso ao estoque/);
      await assert.rejects(
        db.query(`select catalogo_registrar_alerta('forjado',$1,null,null,'x')`, [a1]),
        /Sem acesso ao estoque/);
      await assert.rejects(
        db.query('select catalogo_resolver_alerta($1)', [alertaId]), /Sem acesso ao estoque/);
    });
    assert.equal((await reserva(a1)).qty_on_hand, 3); // nada mudou
    assert.equal((await one('select resolvido_at from catalogo_alertas where id=$1', [alertaId])).resolvido_at, null);
    await comoUsuario(staff, async () => {
      // p_actor e GUC app.actor forjados: autor gravado é o do auth.uid().
      await db.query(`select set_config('app.actor','forjado-guc',false)`);
      assert.equal((await one(
        'select catalogo_ajustar_estoque($1,1,$2,$3) novo', [a1, 'contagem', 'forjado'])).novo, 4);
      assert.equal((await one(
        'select catalogo_resolver_alerta($1) ok', [alertaId])).ok, true);
      // Escrita direta na tabela: revogada mesmo para staff com policy.
      await assert.rejects(
        db.query('update catalogo_estoque set qty_on_hand=99 where catalogo_id=$1', [a1]),
        /permission denied/);
      await assert.rejects(
        db.query('delete from catalogo_estoque where catalogo_id=$1', [a1]),
        /permission denied/);
      await assert.rejects(
        db.query(`update catalogo_etiquetas set estado='liberada'`), /permission denied/);
      await assert.rejects(db.exec('truncate catalogo_estoque'), /permission denied/);
      await assert.rejects(db.exec('truncate catalogo_movimentacoes'), /permission denied/);
      // Select direto continua permitido para staff.
      assert.equal((await one(
        'select qty_on_hand from catalogo_estoque where catalogo_id=$1', [a1])).qty_on_hand, 4);
    });
    const ajusteA1 = await one(
      `select actor from catalogo_movimentacoes where catalogo_id=$1 and tipo='ajuste_manual'`, [a1]);
    assert.equal(ajusteA1.actor, 'Staff Teste');
    // Ajuste além do saldo recusa inteiro, sem truncar para zero.
    await assert.rejects(
      db.query('select catalogo_ajustar_estoque($1,-5,$2,$3)', [a1, 'erro', 'staff']),
      /ficaria negativo/);
    assert.equal((await reserva(a1)).qty_on_hand, 4);
    assert.equal((await one(
      `select count(*)::int n from catalogo_movimentacoes
        where catalogo_id=$1 and tipo='ajuste_manual'`, [a1])).n, 1);

    // ---- Truncate bloqueado até para service_role (trigger) -------------
    await db.exec('set role service_role');
    try {
      await assert.rejects(db.exec('truncate catalogo_movimentacoes'), /não podem ser truncadas/);
      await assert.rejects(db.exec('truncate catalogo_alertas'), /não podem ser truncadas/);
      await assert.rejects(db.exec('truncate catalogo_etiquetas cascade'), /não podem ser truncadas/);
    } finally { await db.exec('reset role'); }

    // ---- Re-sync closed (mesmo valor) não ressuscita etiqueta -----------
    const r1 = await item('R1', 1);
    const cliA = await cliente('A'); const cliB = await cliente('B');
    const loteR1 = lot({ catalogoIds: [r1] });
    await save(prog(1), 0, [loteR1]);
    const crmR1 = await arrematar(loteR1.id, cliA);
    await db.query(`update lots set status='cancelled', payment_expired_at=now() where id=$1`, [crmR1]);
    await db.query(`update catalogo_etiquetas set quarentena_ate=now()-interval '1 hour' where crm_lot_id=$1`, [crmR1]);
    const loteR1b = lot({ catalogoIds: [r1] });
    await save(prog(2), 0, [loteR1b]); // reprogramada após vencer
    // Re-sync do encerramento antigo, mesmo líder: nada ressuscita.
    await db.query(
      `update auction_program_lots set execution_status='closed', leader_cents=2000 where id=$1`,
      [loteR1.id]);
    assert.equal((await etiquetaDe(crmR1)).estado, 'quarentena');
    let rr = await reserva(r1);
    assert.deepEqual([rr.qty_on_hand, rr.qty_reservado, rr.qty_comprometido, rr.qty_disponivel], [1, 1, 0, 0]);
    assert.ok(rr.qty_disponivel >= 0);
    // Novo arremata; re-sync dos dois continua sem duplicar/ressuscitar.
    const crmR1b = await arrematar(loteR1b.id, cliB);
    await db.query(
      `update auction_program_lots set execution_status='closed', leader_cents=2000 where id in ($1,$2)`,
      [loteR1.id, loteR1b.id]);
    rr = await reserva(r1);
    assert.deepEqual([rr.qty_comprometido, rr.qty_disponivel], [1, 0]);
    assert.equal((await one(
      `select count(*)::int n from catalogo_etiquetas
        where catalogo_id=$1 and estado='comprometida'`, [r1])).n, 1);
    assert.equal((await etiquetaDe(crmR1b)).estado, 'comprometida');

    // ---- Vínculo tardio após pago/cancelado reconcilia ------------------
    // Pago: etiqueta órfã do arremate, lote do cliente já pago ao amarrar.
    const v1 = await item('V1', 1);
    const loteV1 = lot({ catalogoIds: [v1] });
    await save(prog(3), 0, [loteV1]);
    await db.query(
      `update auction_program_lots set execution_status='closed', leader_cents=2000, closed_at=now() where id=$1`,
      [loteV1.id]); // sem crm_lot_id: etiqueta comprometida órfã
    const crmPago = (await one(
      `insert into lots(customer_id,title,status,paid_at) values($1,'Lote','paid',now()) returning id`,
      [cliA])).id;
    await db.query('update auction_program_lots set crm_lot_id=$1 where id=$2', [crmPago, loteV1.id]);
    const etV1 = await etiquetaDe(crmPago);
    assert.deepEqual([etV1.estado, etV1.customer_id], ['paga', cliA]);
    assert.deepEqual(
      (({ qty_on_hand, qty_comprometido, qty_disponivel }) => [qty_on_hand, qty_comprometido, qty_disponivel])(await reserva(v1)),
      [0, 0, 0]); // baixa definitiva no vínculo, uma única vez
    assert.ok((await db.query(
      `select 1 from catalogo_movimentacoes where catalogo_id=$1 and tipo='baixa_vinculo_tardio'`, [v1])).rows.length);
    // Cancelado: quarentena contada do cancelamento, não do vínculo.
    const v2 = await item('V2', 1);
    const loteV2 = lot({ catalogoIds: [v2] });
    await save(prog(4), 0, [loteV2]);
    await db.query(
      `update auction_program_lots set execution_status='closed', leader_cents=2000, closed_at=now() where id=$1`,
      [loteV2.id]);
    const expiradoEm = (await one(`select now()-interval '10 hours' t`)).t;
    const crmCancelado = (await one(
      `insert into lots(customer_id,title,status,payment_expired_at)
       values($1,'Lote','cancelled',$2) returning id`, [cliB, expiradoEm])).id;
    await db.query('update auction_program_lots set crm_lot_id=$1 where id=$2', [crmCancelado, loteV2.id]);
    const etV2 = await etiquetaDe(crmCancelado);
    assert.deepEqual([etV2.estado, etV2.customer_id], ['quarentena', cliB]);
    assert.equal(new Date(etV2.quarentena_ate).getTime(),
      new Date(expiradoEm).getTime() + 48 * 3600000);
    assert.equal((await reserva(v2)).qty_disponivel, 0);

    // ---- Troca de cliente do lote e troca do crm_lot_id -----------------
    const t1 = await item('T1', 1);
    const loteT1 = lot({ catalogoIds: [t1] });
    await save(prog(5), 0, [loteT1]);
    const crmT1 = await arrematar(loteT1.id, cliA);
    await db.query('update lots set customer_id=$1 where id=$2', [cliB, crmT1]);
    assert.equal((await etiquetaDe(crmT1)).customer_id, cliB); // acompanha
    const movTroca = await one(
      `select detalhe from catalogo_movimentacoes where catalogo_id=$1 and tipo='troca_cliente'`, [t1]);
    assert.deepEqual([movTroca.detalhe.customer_id_anterior, movTroca.detalhe.customer_id_novo], [cliA, cliB]);
    // Depois de pago, troca de cliente não move a etiqueta: gera alerta.
    await db.query(`update lots set status='paid' where id=$1`, [crmT1]);
    const cliC = await cliente('C');
    await db.query('update lots set customer_id=$1 where id=$2', [cliC, crmT1]);
    assert.equal((await etiquetaDe(crmT1)).customer_id, cliB);
    assert.ok((await db.query(
      `select 1 from catalogo_alertas where tipo='troca_cliente_lote_pago' and crm_lot_id=$1`,
      [crmT1])).rows.length);
    // Troca do crm_lot_id da programação move etiqueta e cliente.
    const t2 = await item('T2', 1);
    const loteT2 = lot({ catalogoIds: [t2] });
    await save(prog(6), 0, [loteT2]);
    const crmT2a = await arrematar(loteT2.id, cliA);
    const crmT2b = (await one(
      `insert into lots(customer_id,title,status) values($1,'Lote','pending_payment') returning id`,
      [cliB])).id;
    await db.query('update auction_program_lots set crm_lot_id=$1 where id=$2', [crmT2b, loteT2.id]);
    const etT2 = await etiquetaDe(crmT2b);
    assert.deepEqual([etT2.estado, etT2.customer_id], ['comprometida', cliB]);
    assert.equal(await etiquetaDe(crmT2a), undefined);

    // ---- Exclusão de lote do cliente e de lote da programação -----------
    const e1 = await item('E1', 1);
    const loteE1 = lot({ catalogoIds: [e1] });
    await save(prog(7), 0, [loteE1]);
    const crmE1 = await arrematar(loteE1.id, cliA);
    await db.query(
      `select catalogo_registrar_alerta('teste_exclusao',$1,$2,$3,'alerta do lote')`,
      [e1, crmE1, cliA]);
    await db.query('delete from lots where id=$1', [crmE1]);
    const etE1 = await one('select * from catalogo_etiquetas where catalogo_id=$1', [e1]);
    assert.deepEqual([etE1.estado, etE1.crm_lot_id, etE1.customer_id], ['liberada', null, null]);
    assert.equal((await one(
      'select crm_lot_id from auction_program_lots where id=$1', [loteE1.id])).crm_lot_id, null);
    assert.equal((await reserva(e1)).qty_disponivel, 1); // nada fica ocupado
    const movExclusao = await one(
      `select de_estado, crm_lot_id, customer_id from catalogo_movimentacoes
        where catalogo_id=$1 and tipo='liberada_exclusao_lote'`, [e1]);
    assert.deepEqual([movExclusao.de_estado, movExclusao.crm_lot_id, movExclusao.customer_id],
      ['comprometida', crmE1, cliA]); // histórico guarda o excluído
    assert.equal((await db.query(
      `select 1 from catalogo_movimentacoes where catalogo_id=$1 and tipo='desvinculada'`,
      [e1])).rows.length, 0); // exclusão não vira órfã no caminho
    assert.ok((await one(
      `select resolvido_at from catalogo_alertas where tipo='teste_exclusao'`)).resolvido_at);
    // Lote da programação agendado excluído libera a reserva derivada.
    const e2 = await item('E2', 1);
    const loteE2 = lot({ catalogoIds: [e2] });
    await save(prog(8), 0, [loteE2]);
    assert.equal((await reserva(e2)).qty_reservado, 1);
    await db.query('delete from auction_program_lots where id=$1', [loteE2.id]);
    assert.deepEqual(
      (({ qty_reservado, qty_disponivel }) => [qty_reservado, qty_disponivel])(await reserva(e2)), [0, 1]);
    // Lote da programação encerrado excluído: etiqueta do cliente sobrevive.
    const e3 = await item('E3', 1);
    const loteE3 = lot({ catalogoIds: [e3] });
    await save(prog(9), 0, [loteE3]);
    const crmE3 = await arrematar(loteE3.id, cliA);
    await db.query('delete from auction_program_lots where id=$1', [loteE3.id]);
    const etE3 = await etiquetaDe(crmE3);
    assert.deepEqual([etE3.estado, etE3.program_lot_id], ['comprometida', null]);
    assert.equal((await reserva(e3)).qty_disponivel, 0);

    // ---- Guard: virar controlado abaixo do ocupado é recusado -----------
    const g1 = await item('G1', 0); // sem saldo: monta livre
    await save(prog(10), 0, [lot({ catalogoIds: [g1] }), lot({ catalogoIds: [g1] })]);
    assert.equal((await reserva(g1)).qty_reservado, 2);
    await assert.rejects(
      db.query('update catalogo_estoque set qty_on_hand=1 where catalogo_id=$1', [g1]),
      /abaixo do ocupado/); // lançar 1 com 2 ocupadas criaria disponível -1
    await assert.rejects(
      db.query('update catalogo_estoque set controlado=true where catalogo_id=$1', [g1]),
      /abaixo do ocupado/);
    const g1Depois = await reserva(g1);
    assert.deepEqual([g1Depois.qty_on_hand, g1Depois.controlado], [0, false]); // intacto
    await db.query('update catalogo_estoque set qty_on_hand=2 where catalogo_id=$1', [g1]);
    const g1Ok = await reserva(g1);
    assert.deepEqual([g1Ok.controlado, g1Ok.qty_disponivel], [true, 0]);

    // ---- Mensagem de expiração com e sem etiqueta -----------------------
    const m1 = await item('M1', 1);
    const loteM1 = lot({ catalogoIds: [m1] });
    await save(prog(11), 0, [loteM1]);
    const crmM1 = await arrematar(loteM1.id, cliA);
    await db.query(
      `update lots set code='M-1', arremate_value=2000,
         payment_due_at=now()-interval '1 hour' where id=$1`, [crmM1]);
    assert.equal((await one('select expire_unpaid_auction_lot($1) ok', [crmM1])).ok, true);
    const etM1 = await etiquetaDe(crmM1);
    assert.equal(etM1.estado, 'quarentena');
    const prazo = (await one(
      `select to_char($1::timestamptz at time zone 'America/Sao_Paulo','DD/MM HH24:MI') t`,
      [etM1.quarentena_ate])).t;
    const notifM1 = await one(
      `select body from customer_notifications where dedupe_key like 'auction_expired:'||$1||':%'`,
      [crmM1]);
    assert.ok(notifM1.body.includes(`guardada em quarentena até ${prazo}`), notifM1.body);
    assert.match(notifM1.body, /fale com o SAC para reabrir o Pix/);
    // Sem etiqueta (nada controlado): nenhuma promessa de unidade guardada.
    const crmSemEtiqueta = (await one(
      `insert into lots(customer_id,title,status,code,arremate_value,payment_due_at)
       values($1,'Lote','pending_payment','S-1',2000,now()-interval '1 hour') returning id`,
      [cliB])).id;
    assert.equal((await one(
      'select expire_unpaid_auction_lot($1) ok', [crmSemEtiqueta])).ok, true);
    const notifSem = await one(
      `select body from customer_notifications where dedupe_key like 'auction_expired:'||$1||':%'`,
      [crmSemEtiqueta]);
    assert.match(notifSem.body, /disponibilidade da unidade será conferida na hora/);
    assert.doesNotMatch(notifSem.body, /quarentena|guardada/);
  } finally { await db.close(); }
});
