begin;
create or replace function public.open_envelope_batch(p_customer uuid,p_units uuid[],p_rolls integer[],p_player_rolls integer[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare unit uuid; result jsonb:='[]'; opened jsonb; idx integer:=0;
begin
 if cardinality(p_rolls) is distinct from cardinality(p_units) or cardinality(p_player_rolls) is distinct from cardinality(p_units) then raise exception 'Sorteio inválido.'; end if;
 if exists(select 1 from unnest(p_rolls||p_player_rolls) roll where roll is null or roll not between 0 and 999999) then raise exception 'Sorteio inválido.'; end if;
 if cardinality(p_units) is null or cardinality(p_units) not between 1 and 10
 or cardinality(p_units)<>(select count(distinct x) from unnest(p_units) x) then
   raise exception 'Selecione de 1 a 10 pacotes diferentes.';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_customer::text,0));
 foreach unit in array p_units loop
   idx:=idx+1;
   opened:=public.open_envelope_unit(p_customer,unit,
     p_rolls[idx],p_player_rolls[idx]);
   result:=result||jsonb_build_array(opened);
 end loop;
 return result;
end; $$;
revoke all on function public.open_envelope_batch(uuid,uuid[],integer[],integer[]) from public,anon,authenticated;
grant execute on function public.open_envelope_batch(uuid,uuid[],integer[],integer[]) to service_role;

create or replace function public.configure_envelopes_atomic(p_actor uuid,p_catalog text,p_values jsonb)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.admin_profiles where id=p_actor and role='owner') then
   raise exception 'Acesso negado.' using errcode='42501';
 end if;
 if p_catalog is null then
   update public.envelope_settings set enabled=(p_values->>'enabled')::boolean,
     fee_percent=(p_values->>'fee_percent')::numeric where id=true;
 else
   update public.envelope_catalog set image=p_values->>'image',price_cents=(p_values->>'price_cents')::integer,
     players=p_values->'players', chances=p_values->'chances',
     active=(p_values->>'active')::boolean,updated_at=now() where id=p_catalog;
   if not found then raise exception 'Pacotinho não encontrado.'; end if;
 end if;
 insert into public.envelope_events(actor_id,event,detail)
 values(p_actor,'configuration_updated',jsonb_build_object('catalog_id',p_catalog,'values',p_values));
end; $$;
revoke all on function public.configure_envelopes_atomic(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.configure_envelopes_atomic(uuid,text,jsonb) to service_role;
commit;
