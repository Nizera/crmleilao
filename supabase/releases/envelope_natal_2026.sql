-- Approved price: R$25.00 (2500 cents).
-- Kept inactive until the application assets are deployed.
-- Existing orders and their snapshots are never updated here.
do $natal$
declare price constant integer := 2500;
begin
  alter table public.envelope_catalog drop constraint envelope_catalog_id_check;
  alter table public.envelope_catalog add constraint envelope_catalog_id_check
    check (id in ('lendas','estrelas','desafiante','natal'));
  alter table public.envelope_catalog add column if not exists card_back_image text
    not null default '/envelopes/card-back-v1.webp';
  insert into public.envelope_catalog(id,name,price_cents,image,card_back_image,players,chances,active)
  values('natal','Natal das Legends',price,
    '/envelopes/envelope-natal-named-v2.webp','/envelopes/card-back-natal-v1.webp',
    '["Cristiano Ronaldo","Lionel Messi","Lamine Yamal","Kylian Mbappé","Erling Haaland","Jude Bellingham","Vinícius Júnior","Mohamed Salah","Florian Wirtz","Federico Valverde","Achraf Hakimi","Luis Díaz","Luka Modric","Alphonso Davies","Heung-min Son","Christian Pulisic","Cody Gakpo","Jérémy Doku","Moisés Caicedo","Raúl Jiménez"]'::jsonb,
    '[45,35,15,5]'::jsonb,false)
  on conflict (id) do nothing;
end;
$natal$;
