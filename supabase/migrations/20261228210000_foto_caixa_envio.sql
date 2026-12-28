-- Foto da mercadoria da caixa (ideia do SAC, 28/12/2026).
-- A equipe fotografa o conteudo na separacao, por cliente e data de envio.
-- A foto acompanha a caixa: vincula sozinha a etiqueta emitida daquela
-- data, desvincula se a etiqueta cancelar e revincula na reemissao.
-- Bucket PRIVADO: cliente so ve por URL assinada gerada no servidor,
-- depois do frete emitido e do periodo da caixa encerrado.

create table if not exists public.shipment_box_photos (
  id            uuid primary key default gen_random_uuid(),
  customer_id   uuid not null references public.customers(id) on delete restrict,
  shipping_date date not null,
  shipment_id   uuid references public.shipments(id) on delete set null,
  storage_path  text not null unique,
  -- Uma foto geral da caixa por cliente e data; refazer substitui.
  unique (customer_id, shipping_date),
  content_type  text not null check (content_type in ('image/jpeg','image/png','image/webp')),
  size_bytes    integer not null check (size_bytes > 0 and size_bytes <= 6291456),
  created_by    uuid references public.admin_profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);

comment on table public.shipment_box_photos is
  'Foto do conteudo da caixa tirada na separacao, por cliente e data de envio. Historico por envio; bucket privado shipment-box-photos.';

create index if not exists shipment_box_photos_customer_date_idx
  on public.shipment_box_photos (customer_id, shipping_date, created_at);
create index if not exists shipment_box_photos_shipment_idx
  on public.shipment_box_photos (shipment_id);

alter table public.shipment_box_photos enable row level security;
-- Sem policies: so o servidor (service role) le e escreve. Cliente nunca
-- consulta a tabela nem o bucket direto; recebe URL assinada curta.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shipment-box-photos', 'shipment-box-photos', false, 6291456,
        array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Vinculo automatico foto <-> etiqueta da mesma caixa (cliente + data).
-- Emitiu (released/posted/delivered): foto entra na etiqueta.
-- Cancelou: foto volta para a caixa sem etiqueta, pronta para reemissao.
create or replace function public.link_box_photos_to_shipment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('released','posted','delivered') then
    update public.shipment_box_photos
       set shipment_id = new.id
     where customer_id = new.customer_id
       and shipping_date = new.batch_date
       and shipment_id is null;
  elsif new.status = 'cancelled' then
    update public.shipment_box_photos
       set shipment_id = null
     where shipment_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists shipments_link_box_photos on public.shipments;
create trigger shipments_link_box_photos
  after insert or update of status on public.shipments
  for each row execute function public.link_box_photos_to_shipment();

revoke all on function public.link_box_photos_to_shipment() from public, anon, authenticated;
