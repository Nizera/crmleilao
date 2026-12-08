import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Dashboard de Pacotinhos: "Frete líquido (separado)" soma somente frete
// confirmado no período. Review de frete não pode reduzir o líquido dos
// pacotes, e review de pacote sem pagamento confirmado não pode ser
// descontado duas vezes.
test('SQL: dashboard pacotinhos separa frete, review e estorno por período', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.envelope_orders(
        id uuid primary key default gen_random_uuid(), kind text, quantity int,
        amount_cents int, fee_cents int default 0, refunded_cents int default 0,
        status text, created_at timestamptz, paid_at timestamptz);
      create table public.envelope_units(
        id uuid primary key default gen_random_uuid(), order_id uuid,
        rarity text, opened_at timestamptz);
    `);
    await db.exec(fs.readFileSync(
      'supabase/migrations/20261203184710_envelope_dashboard_datetime_window.sql', 'utf8'));

    const rows = [
      // Pacote pago hoje.
      ['pack', 1, 5990, 60, 0, 'paid', '2026-12-07T12:00:00Z', '2026-12-07T12:01:00Z'],
      // Frete pago hoje: líquido 2000 - 20 de taxa.
      ['freight', 1, 2000, 20, 0, 'paid', '2026-12-07T12:02:00Z', '2026-12-07T12:03:00Z'],
      // Frete em análise depois de confirmado: retido, fora do frete líquido
      // e fora do review dos pacotes.
      ['freight', 1, 2000, 20, 0, 'review', '2026-12-07T12:04:00Z', '2026-12-07T12:05:00Z'],
      // Pacote em análise sem confirmação: não entrou no bruto, logo não
      // pode ser descontado do líquido.
      ['pack', 1, 4490, 45, 0, 'review', '2026-12-07T12:06:00Z', null],
      // Pacote confirmado e depois retido: bruto inclui, review desconta.
      ['pack', 1, 3490, 35, 0, 'review', '2026-12-07T12:07:00Z', '2026-12-07T12:08:00Z'],
      // Frete estornado: resta somente a taxa retida.
      ['freight', 1, 2000, 20, 2000, 'refunded', '2026-12-07T12:09:00Z', '2026-12-07T12:10:00Z'],
      // Pendente/expirado e fora do período não entram.
      ['freight', 1, 2000, 20, 0, 'pending', '2026-12-07T12:11:00Z', null],
      ['freight', 1, 2000, 20, 0, 'expired', '2026-12-07T12:12:00Z', null],
      ['freight', 1, 2000, 20, 0, 'paid', '2026-12-06T12:00:00Z', '2026-12-06T12:01:00Z'],
    ];
    for (const row of rows) {
      await db.query(
        `insert into public.envelope_orders
          (kind,quantity,amount_cents,fee_cents,refunded_cents,status,created_at,paid_at)
         values($1,$2,$3,$4,$5,$6,$7,$8)`, row);
    }

    const bugfix = 'supabase/migrations/20261207210000_report_dashboard_bugfix.sql';
    const bugfixSql = fs.readFileSync(bugfix, 'utf8');
    await db.exec(bugfixSql.slice(0, bugfixSql.indexOf('grant execute on function public.envelope_dashboard_window') +
      'grant execute on function public.envelope_dashboard_window(timestamptz,timestamptz) to service_role;'.length));

    const stats = (await db.query(
      `select public.envelope_dashboard_window(
        '2026-12-07T03:00:00Z','2026-12-08T03:00:00Z') stats`)).rows[0].stats;
    assert.equal(stats.gross_cents, 9480);
    assert.equal(stats.fees_cents, 95);
    assert.equal(stats.review_cents, 3490, 'review só de pacote confirmado');
    assert.equal(stats.freight_cents, 1960, 'frete pago líquido menos taxa do estornado');
    assert.equal(stats.sold, 1);
    assert.equal(stats.orders, 1);
  } finally {
    await db.close();
  }
});
