do $migration$
declare
 listing text := pg_get_functiondef('public.get_public_raffles(text,integer,boolean)'::regprocedure);
 detail text := pg_get_functiondef('public.get_public_raffle_detail(uuid,integer)'::regprocedure);
begin
 if strpos(listing,'unit_price,selection_mode')=0 or strpos(detail,'c.unit_price,c.selection_mode')=0 then
  raise exception 'Revisar projeção pública de rifas';
 end if;
 execute replace(listing,'unit_price,selection_mode','unit_price,payment_mode,coin_price,selection_mode');
 execute replace(detail,'c.unit_price,c.selection_mode','c.unit_price,c.payment_mode,c.coin_price,c.coin_tiers,c.price_tiers,c.selection_mode');
end;
$migration$;
