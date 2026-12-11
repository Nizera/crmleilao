import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// Pacote prêmio: PEN replacement valor zero na separação + pacotes fechados
// em "Para abrir"/coleção, sem pedido pago, cobrança, frete ou segundo PEN
// ao abrir. Vizinho comprado continua igual.
const MIGRATION = 'supabase/migrations/20261210010000_premio_pacotinho_colecao.sql';

export async function envelopeGrantFixture() {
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
