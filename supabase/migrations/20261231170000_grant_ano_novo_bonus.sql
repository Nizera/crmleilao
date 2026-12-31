-- Bônus administrativo Ano Novo: concessão gratuita (R$ 0) consome o mesmo
-- pool físico envelope_new_year_stock da compra, sem repetir figurinha.
-- Compra paga mantém preço/reserva atuais; concessão parcial ou disfarçada
-- continua rejeitada.
begin;

create or replace function public.price_new_year_packs() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.admin_grant_batch is not null and new.grant_logistics_id is not null
    and new.kind='pack' and new.amount_cents=0
    and (new.snapshot->>'price_cents')::int = 0 then
   return new;
 end if;
 if (new.snapshot->>'price_cents')::int is distinct from 3500 then
   raise exception 'Preço de Ano Novo inválido.';
 end if;
 new.amount_cents := (new.quantity / 4)*12000 + (new.quantity % 4)*3500 + coalesce(new.freight_cents,0);
 return new;
end $$;

create or replace function public.reserve_new_year_packs() returns trigger
language plpgsql security definer set search_path='' as $$
declare held integer; is_grant boolean;
begin
 is_grant := new.admin_grant_batch is not null and new.grant_logistics_id is not null
   and new.amount_cents=0;
 if new.kind <> 'pack'
    or (new.admin_grant_batch is null) <> (new.grant_logistics_id is null)
    or (is_grant and new.freight_cents<>0)
    or (not is_grant and new.amount_cents<=0) then
   raise exception 'Confira a compra ou concessão de Ano Novo.';
 end if;
 if tg_op='UPDATE' and new.quantity<>old.quantity then raise exception 'Reserva imutável.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ocdl:ano-novo:2027',0));
 if new.status in ('cancelled','failed','expired','refunded') then
   -- Compra paga/revelada fica fora de circulação. Concessão cancelada antes
   -- de qualquer abertura devolve os itens ao pool.
   if (new.paid_at is null and not exists(select 1 from public.envelope_units where order_id=new.id))
      or (is_grant and not exists(select 1 from public.envelope_units where order_id=new.id and opened_at is not null)) then
     update public.envelope_new_year_stock set order_id=null,position=null where order_id=new.id;
   end if;
   return new;
 end if;
 select count(*) into held from public.envelope_new_year_stock where order_id=new.id;
 if held=new.quantity then return new; end if;
 if new.status='review' then return new; end if;
 if held<>0 then raise exception 'Reserva incompleta.'; end if;
 with lottery as materialized (
   select finish,code,gen_random_uuid() ticket from public.envelope_new_year_stock where order_id is null
 ), selected as (
   select finish,code,row_number() over(order by ticket) pos from lottery order by ticket limit new.quantity
 )
 update public.envelope_new_year_stock s set order_id=new.id,position=x.pos
 from selected x where s.finish=x.finish and s.code=x.code and s.order_id is null;
 get diagnostics held=row_count;
 if held<>new.quantity then raise exception 'Estoque insuficiente para Ano Novo. Atualize os pacotinhos.' using errcode='P2027'; end if;
 return new;
end $$;
revoke all on function public.reserve_new_year_packs() from public,anon,authenticated;
revoke all on function public.price_new_year_packs() from public,anon,authenticated;

commit;
