-- Alterar lote ainda não aberto de programação publicada (inclusive com o
-- leilão rodando). Só lote execution_status='scheduled' de programa ativo
-- (pending/scheduled/running). A alteração entra no CRM e vai ao worker
-- como comando 'update_lot'; o worker só aplica se o lote continuar
-- 'scheduled' no motor (sem imagem/enquete enviada). Se o worker recusar
-- (lote já abriu), o ack restaura os valores anteriores (manifest.previous).
begin;
alter table public.auction_program_commands
 drop constraint if exists auction_program_commands_kind_check;
alter table public.auction_program_commands
 add constraint auction_program_commands_kind_check
 check(kind in('publish','cancel','pause','resume','approve_poll','update_lot'));

create or replace function public.update_auction_program_lot(
 p_id uuid,p_lot_id uuid,p_patch jsonb,p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.auction_programs%rowtype; l public.auction_program_lots%rowtype;
 v_title text; v_description text; v_start integer; v_increment integer;
 v_buy_now integer; v_options integer[]; v_previous jsonb; v_manifest jsonb;
begin
 select * into p from public.auction_programs where id=p_id for update;
 if not found then raise exception 'Programação não encontrada.';end if;
 if p.status not in('pending','scheduled','running') then
  raise exception 'Só é possível alterar lote de leilão publicado e ativo.';
 end if;
 select * into l from public.auction_program_lots
  where id=p_lot_id and program_id=p_id for update;
 if not found then raise exception 'Lote não encontrado nesta programação.';end if;
 if l.execution_status<>'scheduled' then
  raise exception 'Este lote já abriu ou encerrou e não pode mais ser alterado.';
 end if;
 if jsonb_typeof(p_patch)<>'object' then raise exception 'Dados do lote inválidos.';end if;

 v_title:=coalesce(nullif(btrim(p_patch->>'title'),''),l.title);
 v_description:=case when p_patch ? 'description' then coalesce(p_patch->>'description','') else l.description end;
 v_start:=coalesce((p_patch->>'startCents')::integer,l.start_cents);
 v_increment:=coalesce((p_patch->>'incrementCents')::integer,l.increment_cents);
 v_buy_now:=case when p_patch ? 'buyNowCents' then (p_patch->>'buyNowCents')::integer else l.buy_now_cents end;
 if p_patch ? 'optionCents' then
  if jsonb_typeof(p_patch->'optionCents')='array' then
   v_options:=(select array_agg(x::integer order by ord)
     from jsonb_array_elements_text(p_patch->'optionCents') with ordinality as t(x,ord));
  elsif jsonb_typeof(p_patch->'optionCents')='null' then v_options:=null;
  else raise exception 'As opções da enquete devem ser uma lista de valores.';end if;
 else v_options:=l.option_cents;end if;

 if length(v_title)>160 then raise exception 'O título deve ter até 160 caracteres.';end if;
 if length(v_description)>1200 then raise exception 'A descrição deve ter até 1.200 caracteres.';end if;
 if v_start<=0 or v_start%100<>0 or v_increment<=0 or v_increment%100<>0 then
  raise exception 'Informe inicial e incremento em reais inteiros, maiores que zero.';
 end if;
 if v_buy_now is not null and (v_buy_now<=v_start or (v_buy_now-v_start)%v_increment<>0) then
  raise exception 'O imediato precisa ser maior que o inicial e seguir o incremento.';
 end if;
 if p.modality='poll' then
  if v_options is null or cardinality(v_options) not between 2 and 12
     or v_options[1]<>v_start or exists(
      select 1 from generate_series(2,cardinality(v_options)) i
      where v_options[i]<=v_options[i-1] or (v_options[i]-v_start)%v_increment<>0) then
   raise exception 'As opções da enquete devem começar no valor inicial, crescer seguindo o incremento e ter de 2 a 12 valores.';
  end if;
  if v_buy_now is not null and v_buy_now<>v_options[cardinality(v_options)] then
   raise exception 'Na enquete, o imediato deve ser a última opção ou ficar desativado.';
  end if;
 elsif v_options is not null then
  raise exception 'As opções só se aplicam à enquete.';
 end if;

 v_previous:=jsonb_build_object('title',l.title,'description',l.description,
  'startCents',l.start_cents,'incrementCents',l.increment_cents,
  'buyNowCents',l.buy_now_cents,'optionCents',to_jsonb(l.option_cents));
 update public.auction_program_lots set title=v_title,description=v_description,
  start_cents=v_start,increment_cents=v_increment,buy_now_cents=v_buy_now,
  option_cents=v_options,updated_at=now() where id=l.id;
 v_manifest:=jsonb_build_object('id',p.id,'modality',p.modality,
  'lot',jsonb_build_object('id',l.engine_lot_id,'programLotId',l.id,'number',l.position,
   'title',v_title,'description',v_description,'startCents',v_start,
   'incrementCents',v_increment,'buyNowCents',v_buy_now,'optionCents',to_jsonb(v_options)),
  'previous',v_previous);
 insert into public.auction_program_commands(program_id,revision,kind,manifest)
  values(p_id,p.revision+1,'update_lot',v_manifest);
 update public.auction_programs set revision=revision+1,error_code=null,updated_at=now()
  where id=p_id returning * into p;
 insert into public.auction_program_audit(program_id,actor,action,detail)
  values(p_id,p_actor,'lot_updated',jsonb_build_object('revision',p.revision,
   'lotId',l.id,'position',l.position,'previous',v_previous,
   'lot',v_manifest->'lot'));
 return jsonb_build_object('id',p.id,'revision',p.revision,'lotId',l.id,
  'position',l.position,'command','update_lot');
end $$;

-- Ack de update_lot: sucesso só limpa o erro; recusa do worker (lote já
-- abriu no motor) restaura os valores anteriores no CRM para não divergir
-- do que foi publicado no grupo.
create or replace function public.ack_auction_program(p_command uuid,p_worker text,p_error text default null) returns void
language plpgsql security invoker set search_path='' as $$
declare c public.auction_program_commands%rowtype; p public.auction_programs%rowtype;
 v_prev jsonb; v_options integer[];
begin
 select * into strict c from public.auction_program_commands where id=p_command;
 select * into strict p from public.auction_programs where id=c.program_id for update;
 select * into strict c from public.auction_program_commands where id=p_command for update;
 if c.status<>'pending' then return;end if;
 update public.auction_program_commands set status=case when p_error is null then 'received' else 'review' end,
  received_at=now(),worker_id=p_worker,error_code=p_error where id=c.id;
 if c.kind='update_lot' then
  if p_error is not null then
   v_prev:=c.manifest->'previous';
   v_options:=case when jsonb_typeof(v_prev->'optionCents')='array' then
    (select array_agg(x::integer order by ord)
     from jsonb_array_elements_text(v_prev->'optionCents') with ordinality as t(x,ord)) end;
   update public.auction_program_lots set title=v_prev->>'title',
    description=coalesce(v_prev->>'description',''),
    start_cents=(v_prev->>'startCents')::integer,
    increment_cents=(v_prev->>'incrementCents')::integer,
    buy_now_cents=(v_prev->>'buyNowCents')::integer,
    option_cents=v_options,updated_at=now()
    where id=(c.manifest->'lot'->>'programLotId')::uuid and program_id=c.program_id;
  end if;
  update public.auction_programs set error_code=p_error,updated_at=now() where id=c.program_id;
 elsif c.kind in('pause','resume') then
  if exists(select 1 from public.auction_program_commands
    where program_id=c.program_id and id<>c.id and status='pending' and kind in('pause','resume')) then
   update public.auction_programs set error_code=null,updated_at=now() where id=c.program_id;
  elsif p_error is not null then
   update public.auction_programs set pause_state=case when c.kind='pause' then 'running' else 'paused' end,
    error_code=p_error,updated_at=now() where id=c.program_id;
  else
   update public.auction_programs set pause_state=case when c.kind='pause' then 'paused' else 'running' end,
    error_code=null,updated_at=now() where id=c.program_id;
  end if;
 else
  update public.auction_programs set status=case when p_error is not null then 'review'
   when c.kind='cancel' then 'cancelled' when status='pending' then 'scheduled' else status end,
   pause_state=case when c.kind='cancel' and p_error is null then 'running' else pause_state end,
   error_code=p_error,updated_at=now() where id=c.program_id;
  if c.kind='cancel' and p_error is null then update public.auction_program_lots set execution_status='cancelled',sync_status='synced' where program_id=c.program_id;end if;
 end if;
 insert into public.auction_program_audit(program_id,actor,action,detail) values(c.program_id,p_worker,'command_ack',jsonb_build_object('command',c.id,'kind',c.kind,'error',p_error));
end $$;

revoke all on function public.update_auction_program_lot(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.update_auction_program_lot(uuid,uuid,jsonb,text) to service_role;
commit;
