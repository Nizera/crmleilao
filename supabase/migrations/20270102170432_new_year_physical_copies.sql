begin;
set local lock_timeout='4s';
select pg_advisory_xact_lock(hashtextextended('ocdl:ano-novo:2027',0));
alter table public.envelope_new_year_stock
 add column copy_no integer not null default 1 check (copy_no>0),
 drop constraint envelope_new_year_stock_pkey,
 add primary key (finish,code,copy_no);
CREATE OR REPLACE FUNCTION public.reserve_new_year_packs()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
   select finish,code,copy_no,gen_random_uuid() ticket from public.envelope_new_year_stock where order_id is null
 ), selected as (
   select finish,code,copy_no,row_number() over(order by ticket) pos from lottery order by ticket limit new.quantity
 )
 update public.envelope_new_year_stock s set order_id=new.id,position=x.pos
 from selected x where s.finish=x.finish and s.code=x.code and s.copy_no=x.copy_no and s.order_id is null;
 get diagnostics held=row_count;
 if held<>new.quantity then raise exception 'Estoque insuficiente para Ano Novo. Atualize os pacotinhos.' using errcode='P2027'; end if;
 return new;
end $function$;
commit;
