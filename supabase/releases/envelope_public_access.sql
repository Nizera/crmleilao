begin;
create or replace function public.set_envelope_public_access(p_actor uuid,p_enabled boolean)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.admin_profiles where id=p_actor and role='owner') then
   raise exception 'Acesso negado.' using errcode='42501';
 end if;
 if p_enabled is null then raise exception 'Informe o estado do acesso.'; end if;
 update public.envelope_settings set pilot_only=not p_enabled where id=true;
 insert into public.envelope_events(actor_id,event,detail)
 values(p_actor,'public_access_updated',jsonb_build_object('public_access',p_enabled));
end; $$;
revoke all on function public.set_envelope_public_access(uuid,boolean) from public,anon,authenticated;
grant execute on function public.set_envelope_public_access(uuid,boolean) to service_role;
commit;
