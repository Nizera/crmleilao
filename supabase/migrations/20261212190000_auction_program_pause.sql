-- Pausar/retomar o leilão do agente a partir do CRM (aditiva).
-- O status continua sendo o ciclo de vida (pending/scheduled/running/...);
-- pause_state guarda o estado desejado/confirmado da pausa:
--   running  = não pausado
--   pausing  = comando 'pause' aguardando ack do worker
--   paused   = worker confirmou a pausa
--   resuming = comando 'resume' aguardando ack do worker
-- Comandos vão para a fila existente auction_program_commands com
-- kind 'pause'/'resume' e manifest {id, modality}; o worker confirma
-- pelo ack_auction_program de sempre.
begin;
alter table public.auction_programs
 add column if not exists pause_state text not null default 'running'
 check(pause_state in('running','pausing','paused','resuming'));
alter table public.auction_program_commands
 drop constraint if exists auction_program_commands_kind_check;
alter table public.auction_program_commands
 add constraint auction_program_commands_kind_check
 check(kind in('publish','cancel','pause','resume'));

-- Pede pausa/retomada de forma idempotente: repetir o mesmo pedido não
-- cria comando novo. Alternar enquanto um comando aguarda ack enfileira
-- o comando contrário depois dele (o worker processa em ordem e o ack
-- final é quem confirma o estado). Só programa publicado/ativo.
create or replace function public.set_auction_program_paused(p_id uuid,p_paused boolean,p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.auction_programs%rowtype; v_kind text; v_state text;
begin
 select * into p from public.auction_programs where id=p_id for update;
 if not found then raise exception 'Programação não encontrada.';end if;
 if p.status not in('pending','scheduled','running') then
  raise exception 'Só é possível pausar ou retomar um leilão publicado e ativo.';
 end if;
 if p_paused and p.pause_state in('pausing','paused') then
  return jsonb_build_object('id',p.id,'status',p.status,'pause_state',p.pause_state,'revision',p.revision,'command',null);
 end if;
 if not p_paused and p.pause_state in('running','resuming') then
  return jsonb_build_object('id',p.id,'status',p.status,'pause_state',p.pause_state,'revision',p.revision,'command',null);
 end if;
 v_kind:=case when p_paused then 'pause' else 'resume' end;
 v_state:=case when p_paused then 'pausing' else 'resuming' end;
 insert into public.auction_program_commands(program_id,revision,kind,manifest)
  values(p_id,p.revision+1,v_kind,jsonb_build_object('id',p_id,'modality',p.modality));
 update public.auction_programs
  set pause_state=v_state,revision=revision+1,error_code=null,updated_at=now()
  where id=p_id returning * into p;
 insert into public.auction_program_audit(program_id,actor,action,detail)
  values(p_id,p_actor,v_kind||'_requested',jsonb_build_object('revision',p.revision));
 return jsonb_build_object('id',p.id,'status',p.status,'pause_state',p.pause_state,'revision',p.revision,'command',v_kind);
end $$;

-- Ack: publish/cancel seguem como antes. Pause/resume só confirmam o
-- pause_state; erro do worker volta ao estado anterior (dá para tentar
-- de novo pelo botão) em vez de mandar o programa para revisão. Se já
-- existe outro comando de pausa/retomada na fila, o estado desejado é
-- o dele e este ack não mexe no pause_state.
create or replace function public.ack_auction_program(p_command uuid,p_worker text,p_error text default null) returns void
language plpgsql security invoker set search_path='' as $$
declare c public.auction_program_commands%rowtype; p public.auction_programs%rowtype;
begin
 select * into strict c from public.auction_program_commands where id=p_command;
 select * into strict p from public.auction_programs where id=c.program_id for update;
 select * into strict c from public.auction_program_commands where id=p_command for update;
 if c.status<>'pending' then return;end if;
 update public.auction_program_commands set status=case when p_error is null then 'received' else 'review' end,
  received_at=now(),worker_id=p_worker,error_code=p_error where id=c.id;
 if c.kind in('pause','resume') then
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

revoke all on function public.set_auction_program_paused(uuid,boolean,text),
 public.ack_auction_program(uuid,text,text) from public,anon,authenticated;
grant execute on function public.set_auction_program_paused(uuid,boolean,text),
 public.ack_auction_program(uuid,text,text) to service_role;
commit;
