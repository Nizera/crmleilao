-- Use an ASCII-only Unicode escape so transport encoding cannot corrupt Lilas.
alter table public.envelope_units
 drop constraint envelope_units_rarity_check;
alter table public.envelope_units
 add constraint envelope_units_rarity_check
 check (rarity in (U&'Lil\00E1s','Bronze','Prata','Dourada'));
