-- Foto da caixa: correcoes do estresse de 28/12/2026 (PR #102).
-- 1. Vinculo foto <-> etiqueta com regra unica: a foto pertence a
--    PRIMEIRA etiqueta emitida da caixa (menor created_at, desempate id).
--    Cancelar a vinculada revincula na restante; corrigir batch_date ou
--    customer_id da etiqueta reavalia o vinculo dos dois lados.
-- 2. Adiamento depois da foto: adiamento TOTAL (nada fica na data
--    original) leva a foto junto; PARCIAL mantem a foto na data original
--    marcada para refazer (needs_retake) e a caixa nova nasce sem foto.
-- 3. Substituir/remover depois de entregue e proibido (evidencia), com
--    auditoria de quem criou/substituiu/removeu.
-- 4. Arquivo orfao no bucket (remove falhou) fica registrado para
--    reconciliacao, nunca some em silencio.
-- 5. Bucket com teto alcancavel: 3,5 MiB (a Vercel corta o corpo em
--    4,5 MB; o cliente comprime para ~500 KB).

alter table public.shipment_box_photos
  add column if not exists needs_retake boolean not null default false,
  add column if not exists retake_reason text;

comment on column public.shipment_box_photos.needs_retake is
  'Conteudo da caixa mudou depois da foto (adiamento parcial): equipe precisa refazer.';

create table if not exists public.shipment_box_photo_audit (
  id            uuid primary key default gen_random_uuid(),
  action        text not null check (action in ('create','replace','delete','move','retake')),
  customer_id   uuid not null,
  shipping_date date not null,
  photo_id      uuid,
  old_path      text,
  new_path      text,
  actor_id      uuid references public.admin_profiles(id) on delete set null,
  detail        text,
  created_at    timestamptz not null default now()
);
create index if not exists shipment_box_photo_audit_customer_idx
  on public.shipment_box_photo_audit (customer_id, shipping_date, created_at desc);
alter table public.shipment_box_photo_audit enable row level security;
revoke all on public.shipment_box_photo_audit from public, anon, authenticated;
grant all on public.shipment_box_photo_audit to service_role;

create table if not exists public.shipment_box_photo_orphans (
  id            uuid primary key default gen_random_uuid(),
  storage_path  text not null,
  reason        text not null,
  resolved_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists shipment_box_photo_orphans_open_idx
  on public.shipment_box_photo_orphans (created_at) where resolved_at is null;
alter table public.shipment_box_photo_orphans enable row level security;
revoke all on public.shipment_box_photo_orphans from public, anon, authenticated;
grant all on public.shipment_box_photo_orphans to service_role;

update storage.buckets
   set file_size_limit = 3670016
 where id = 'shipment-box-photos';

-- ---------------------------------------------------------------------
-- Regra unica de vinculo: primeira etiqueta emitida da caixa.
-- Reavalia uma caixa (cliente + data) inteira: foto aponta para a
-- primeira etiqueta released/posted/delivered, ou para nenhuma.
-- ---------------------------------------------------------------------
create or replace function public.relink_box_photo(p_customer uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shipment uuid;
begin
  if p_customer is null or p_date is null then return; end if;
  select s.id into v_shipment
    from public.shipments s
   where s.customer_id = p_customer
     and s.batch_date = p_date
     and s.status in ('released','posted','delivered')
   order by s.created_at, s.id
   limit 1;
  update public.shipment_box_photos
     set shipment_id = v_shipment
   where customer_id = p_customer
     and shipping_date = p_date
     and shipment_id is distinct from v_shipment;
end;
$$;
revoke all on function public.relink_box_photo(uuid, date) from public, anon, authenticated, service_role;

create or replace function public.link_box_photos_to_shipment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.relink_box_photo(old.customer_id, old.batch_date);
    return old;
  end if;
  if tg_op = 'UPDATE' then
    -- Correcao de data/cliente: a caixa antiga tambem reavalia
    -- (foto nao fica presa a etiqueta que saiu da caixa).
    if old.customer_id is distinct from new.customer_id
       or old.batch_date is distinct from new.batch_date then
      perform public.relink_box_photo(old.customer_id, old.batch_date);
    end if;
  end if;
  perform public.relink_box_photo(new.customer_id, new.batch_date);
  return new;
end;
$$;
revoke all on function public.link_box_photos_to_shipment() from public, anon, authenticated, service_role;

drop trigger if exists shipments_link_box_photos on public.shipments;
create trigger shipments_link_box_photos
  after insert or update of status, batch_date, customer_id or delete on public.shipments
  for each row execute function public.link_box_photos_to_shipment();

-- ---------------------------------------------------------------------
-- Trava de evidencia: foto de caixa entregue nao substitui nem remove.
-- Vinculo (shipment_id) e marca de refazer continuam permitidos.
-- ---------------------------------------------------------------------
create or replace function public.guard_delivered_box_photo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if old.shipment_id is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  select status into v_status from public.shipments where id = old.shipment_id;
  if v_status is distinct from 'delivered' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE'
     or new.storage_path is distinct from old.storage_path
     or new.customer_id is distinct from old.customer_id
     or new.shipping_date is distinct from old.shipping_date then
    raise exception 'Foto de caixa ja entregue nao pode ser substituida nem removida.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_delivered_box_photo() from public, anon, authenticated, service_role;

drop trigger if exists shipment_box_photos_guard_delivered on public.shipment_box_photos;
create trigger shipment_box_photos_guard_delivered
  before update or delete on public.shipment_box_photos
  for each row execute function public.guard_delivered_box_photo();

-- ---------------------------------------------------------------------
-- Upload/remocao atomicos com auditoria. O upsert devolve o caminho
-- anterior para o servidor apagar o arquivo velho; duas fotos
-- simultaneas da mesma caixa serializam na linha (for update) e o
-- perdedor nao deixa orfao silencioso.
-- ---------------------------------------------------------------------
create or replace function public.upsert_shipment_box_photo(
  p_id uuid, p_customer uuid, p_date date, p_shipment uuid,
  p_path text, p_content_type text, p_size integer, p_actor uuid
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.shipment_box_photos%rowtype;
  v_status text;
begin
  select * into v_old from public.shipment_box_photos
   where customer_id = p_customer and shipping_date = p_date
   for update;
  if found and v_old.shipment_id is not null then
    select status into v_status from public.shipments where id = v_old.shipment_id;
    if v_status = 'delivered' then
      raise exception 'Foto de caixa ja entregue nao pode ser substituida nem removida.'
        using errcode = 'P0001';
    end if;
  end if;
  if p_shipment is not null then
    select status into v_status from public.shipments where id = p_shipment;
    if v_status = 'delivered' then
      raise exception 'Caixa ja entregue: foto nao pode ser criada nem substituida.'
        using errcode = 'P0001';
    end if;
  end if;
  insert into public.shipment_box_photos
    (id, customer_id, shipping_date, shipment_id, storage_path,
     content_type, size_bytes, created_by, created_at, needs_retake, retake_reason)
  values
    (p_id, p_customer, p_date, p_shipment, p_path,
     p_content_type, p_size, p_actor, now(), false, null)
  on conflict (customer_id, shipping_date) do update
    set id = excluded.id,
        shipment_id = excluded.shipment_id,
        storage_path = excluded.storage_path,
        content_type = excluded.content_type,
        size_bytes = excluded.size_bytes,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        needs_retake = false,
        retake_reason = null;
  insert into public.shipment_box_photo_audit
    (action, customer_id, shipping_date, photo_id, old_path, new_path, actor_id)
  values
    (case when v_old.id is null then 'create' else 'replace' end,
     p_customer, p_date, p_id, v_old.storage_path, p_path, p_actor);
  return v_old.storage_path;
end;
$$;
revoke all on function public.upsert_shipment_box_photo(uuid, uuid, date, uuid, text, text, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.upsert_shipment_box_photo(uuid, uuid, date, uuid, text, text, integer, uuid)
  to service_role;

create or replace function public.delete_shipment_box_photo(
  p_photo uuid, p_customer uuid, p_date date, p_actor uuid
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.shipment_box_photos%rowtype;
  v_status text;
begin
  select * into v_old from public.shipment_box_photos
   where id = p_photo and customer_id = p_customer and shipping_date = p_date
   for update;
  if not found then return null; end if;
  if v_old.shipment_id is not null then
    select status into v_status from public.shipments where id = v_old.shipment_id;
    if v_status = 'delivered' then
      raise exception 'Foto de caixa ja entregue nao pode ser substituida nem removida.'
        using errcode = 'P0001';
    end if;
  end if;
  delete from public.shipment_box_photos where id = v_old.id;
  insert into public.shipment_box_photo_audit
    (action, customer_id, shipping_date, photo_id, old_path, new_path, actor_id)
  values ('delete', p_customer, p_date, v_old.id, v_old.storage_path, null, p_actor);
  return v_old.storage_path;
end;
$$;
revoke all on function public.delete_shipment_box_photo(uuid, uuid, date, uuid)
  from public, anon, authenticated;
grant execute on function public.delete_shipment_box_photo(uuid, uuid, date, uuid)
  to service_role;

-- ---------------------------------------------------------------------
-- Adiamento/antecipacao depois da foto (trigger diferido: roda no fim
-- da transacao, quando TODOS os itens ja mudaram de data).
--   total   (nada resta na data original): a foto acompanha a caixa.
--   parcial (algo resta): foto fica na data original marcada para
--           refazer; foto ja existente na data nova tambem marca
--           (entraram itens que ela nao mostra).
-- Foto de caixa entregue nunca se move.
-- ---------------------------------------------------------------------
create or replace function public.box_photo_on_shipping_date_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer uuid := (to_jsonb(old) ->> 'customer_id')::uuid;
  v_old_date date := (to_jsonb(old) ->> 'shipping_date')::date;
  v_new_date date := (to_jsonb(new) ->> 'shipping_date')::date;
  v_photo public.shipment_box_photos%rowtype;
  v_remaining integer;
  v_status text;
  v_marked integer;
begin
  if v_customer is null or v_old_date is null or v_new_date is null
     or v_old_date = v_new_date then
    return new;
  end if;
  select * into v_photo from public.shipment_box_photos
   where customer_id = v_customer and shipping_date = v_old_date;
  if not found then return new; end if;
  if v_photo.shipment_id is not null then
    select status into v_status from public.shipments where id = v_photo.shipment_id;
    if v_status = 'delivered' then return new; end if;
  end if;

  select
    (select count(*) from public.lots l
      where l.customer_id = v_customer and l.shipping_date = v_old_date
        and l.status in ('paid','pending_payment') and l.shipped_at is null)
  + (select count(*) from public.logistics_pending lp
      where lp.customer_id = v_customer and lp.shipping_date = v_old_date
        and lp.cancelled_at is null)
  + (select count(*) from public.store_orders so
      where so.customer_id = v_customer and so.shipping_date = v_old_date
        and so.payment_status = 'paid' and so.fulfillment_status <> 'fulfilled')
  into v_remaining;

  if v_remaining = 0 then
    if exists (select 1 from public.shipment_box_photos
                where customer_id = v_customer and shipping_date = v_new_date) then
      -- Caixa nova ja tem foto, mas nao mostra os itens que chegaram.
      update public.shipment_box_photos
         set needs_retake = true,
             retake_reason = 'Itens de outra data entraram nesta caixa depois da foto.'
       where customer_id = v_customer and shipping_date = v_new_date;
      update public.shipment_box_photos
         set needs_retake = true,
             retake_reason = 'Caixa movida para outra data que ja tinha foto; conferir.'
       where id = v_photo.id;
    else
      update public.shipment_box_photos
         set shipping_date = v_new_date, shipment_id = null,
             needs_retake = false, retake_reason = null
       where id = v_photo.id;
      perform public.relink_box_photo(v_customer, v_new_date);
      insert into public.shipment_box_photo_audit
        (action, customer_id, shipping_date, photo_id, old_path, new_path, detail)
      values ('move', v_customer, v_new_date, v_photo.id,
              v_photo.storage_path, v_photo.storage_path,
              'Foto acompanhou adiamento total de ' || v_old_date || ' para ' || v_new_date);
    end if;
  else
    update public.shipment_box_photos
       set needs_retake = true,
           retake_reason = 'Parte da caixa mudou de data depois da foto; refazer a foto desta caixa e fotografar a caixa nova.'
     where id = v_photo.id and not needs_retake;
    get diagnostics v_marked = row_count;
    update public.shipment_box_photos
       set needs_retake = true,
           retake_reason = 'Itens de outra data entraram nesta caixa depois da foto.'
     where customer_id = v_customer and shipping_date = v_new_date
       and not needs_retake;
    if v_marked > 0 then
      insert into public.shipment_box_photo_audit
        (action, customer_id, shipping_date, photo_id, old_path, detail)
      values ('retake', v_customer, v_old_date, v_photo.id, v_photo.storage_path,
              'Adiamento parcial de ' || v_old_date || ' para ' || v_new_date);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.box_photo_on_shipping_date_change() from public, anon, authenticated, service_role;

drop trigger if exists lots_box_photo_date_change on public.lots;
create constraint trigger lots_box_photo_date_change
  after update of shipping_date on public.lots
  deferrable initially deferred
  for each row execute function public.box_photo_on_shipping_date_change();

drop trigger if exists logistics_pending_box_photo_date_change on public.logistics_pending;
create constraint trigger logistics_pending_box_photo_date_change
  after update of shipping_date on public.logistics_pending
  deferrable initially deferred
  for each row execute function public.box_photo_on_shipping_date_change();

drop trigger if exists store_orders_box_photo_date_change on public.store_orders;
create constraint trigger store_orders_box_photo_date_change
  after update of shipping_date on public.store_orders
  deferrable initially deferred
  for each row execute function public.box_photo_on_shipping_date_change();
