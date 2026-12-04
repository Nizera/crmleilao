-- Restore known player names corrupted by a previous text encoding conversion.
do $$
declare bad text; good text;
begin
 for bad,good in select * from (values
 (U&'Kylian Mbapp\fffd',U&'Kylian Mbapp\00e9'),
 (U&'Vin\fffdcius J\fffdnior',U&'Vin\00edcius J\00fanior'),
 (U&'Luis D\fffdaz',U&'Luis D\00edaz'),
 (U&'J\fffdr\fffdmy Doku',U&'J\00e9r\00e9my Doku'),
 (U&'Mois\fffds Caicedo',U&'Mois\00e9s Caicedo'),
 (U&'Ra\fffdl Jim\fffdnez',U&'Ra\00fal Jim\00e9nez')
 ) names(bad,good) loop
  update public.envelope_catalog set players=replace(players::text,bad,good)::jsonb where players::text like '%'||bad||'%';
  update public.envelope_orders set snapshot=replace(snapshot::text,bad,good)::jsonb where snapshot::text like '%'||bad||'%';
  update public.envelope_units set player=replace(player,bad,good) where player like '%'||bad||'%';
  update public.logistics_pending set title=replace(title,bad,good),reason=replace(reason,bad,good)
   where source_kind='envelope' and (title like '%'||bad||'%' or reason like '%'||bad||'%');
 end loop;
end $$;
