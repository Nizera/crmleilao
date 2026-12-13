-- Aprovação da apuração da enquete pela tela ao vivo da Programação (aditiva).
-- O botão enfileira comando 'approve_poll' na fila existente; o worker valida
-- a apuração atual (revisão/token internos), fecha os lotes e o lançamento no
-- CRM segue pelo caminho de sempre (import_agent_auction_lot). Antes da
-- aprovação, o worker sincroniza só o estado de exibição (líder/pendências),
-- sem lançar cobrança: import só cria lote com status 'closed'.
begin;
alter table public.auction_programs
 add column if not exists approval_state text not null default 'none'
 check(approval_state in('none','requested','approved'));
alter table public.auction_program_lots
 add column if not exists poll_issues integer not null default 0,
 add column if not exists leader_label text;
alter table public.auction_program_commands
 drop constraint if exists auction_program_commands_kind_check;
alter table public.auction_program_commands
 add constraint auction_program_commands_kind_check
 check(kind in('publish','cancel','pause','resume','approve_poll'));

-- Pede a aprovação de forma idempotente: repetir com comando pendente não
-- cria outro; já aprovado também não. Só enquete publicada/ativa ou em
-- apuração (status 'review' quando todos os lotes estão em revisão).
create or replace function public.request_poll_approval(p_id uuid,p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.auction_programs%rowtype;
begin
 select * into p from public.auction_programs where id=p_id for update;
 if not found then raise exception 'Programação não encontrada.';end if;
 if p.modality<>'poll' then raise exception 'A aprovação de apuração só se aplica à enquete.';end if;
 if p.approval_state='approved' then
  return jsonb_build_object('id',p.id,'status',p.status,'approval_state',p.approval_state,'revision',p.revision,'command',null);
 end if;
 if p.status not in('pending','scheduled','running','review') then
  raise exception 'Só é possível aprovar a apuração de uma enquete publicada e ativa.';
 end if;
 if p.approval_state='requested' and exists(select 1 from public.auction_program_commands
   where program_id=p_id and kind='approve_poll' and status='pending') then
  return jsonb_build_object('id',p.id,'status',p.status,'approval_state',p.approval_state,'revision',p.revision,'command',null);
 end if;
 insert into public.auction_program_commands(program_id,revision,kind,manifest)
  values(p_id,p.revision+1,'approve_poll',jsonb_build_object('id',p_id,'modality','poll','actor',p_actor));
 update public.auction_programs
  set approval_state='requested',revision=revision+1,error_code=null,updated_at=now()
  where id=p_id returning * into p;
 insert into public.auction_program_audit(program_id,actor,action,detail)
  values(p_id,p_actor,'approve_poll_requested',jsonb_build_object('revision',p.revision));
 return jsonb_build_object('id',p.id,'status',p.status,'approval_state',p.approval_state,'revision',p.revision,'command','approve_poll');
end $$;

-- Ack: approve_poll confirma approval_state; erro do worker (apuração ainda
-- não pronta, pendência aberta) volta para 'none' com o motivo em error_code,
-- para o botão poder ser tentado de novo. Publish/cancel/pause/resume como antes.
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
 if c.kind='approve_poll' then
  update public.auction_programs set approval_state=case when p_error is null then 'approved' else 'none' end,
   error_code=p_error,updated_at=now() where id=c.program_id;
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

-- Estado de execução: aceita 'review' (apuração pronta aguardando aprovação)
-- e guarda líder/pendências da enquete para a tela ao vivo. Programa com lote
-- em revisão fica 'review' até aprovar; concluído continua exigindo todos
-- fechados/cancelados e sincronizados.
create or replace function public.record_auction_program_execution(p_program uuid,p_engine text,p_state jsonb,p_lot uuid default null) returns void
language plpgsql security invoker set search_path='' as $$
declare current_status text; next_status text;
begin
 select execution_status into current_status from public.auction_program_lots where program_id=p_program and engine_lot_id=p_engine for update;
 if not found then raise exception 'Lote fora da programação.';end if;
 next_status:=p_state->>'status';
 if next_status not in('scheduled','opening','open','closing','review','closed','cancelled','interrupted') then raise exception 'Estado inválido.';end if;
 if current_status in('closed','cancelled') and next_status<>current_status then return;end if;
 update public.auction_program_lots set execution_status=next_status,opened_at=(p_state->>'openedAt')::timestamptz,
  cutoff=(p_state->>'cutoff')::timestamptz,closed_at=(p_state->>'closedAt')::timestamptz,close_reason=p_state->>'closeReason',
  leader_cents=(p_state->'winner'->>'cents')::integer,offered_cents=(p_state->'winner'->>'offeredCents')::integer,
  poll_issues=case when p_state ? 'pollIssues' then coalesce((p_state->>'pollIssues')::integer,0) else poll_issues end,
  leader_label=case when p_state ? 'leaderLabel' then p_state->>'leaderLabel' else leader_label end,
  crm_lot_id=coalesce(crm_lot_id,p_lot),final_image_path=case when p_lot is not null then p_state->>'imagePath' else final_image_path end,
  sync_status=coalesce(p_state->>'syncState','synced'),updated_at=now()
  where program_id=p_program and engine_lot_id=p_engine;
 update public.auction_programs set status=case
  when not exists(select 1 from public.auction_program_lots where program_id=p_program and
   (execution_status not in('closed','cancelled') or sync_status in('pending','review'))) then 'completed'
  when exists(select 1 from public.auction_program_lots where program_id=p_program and execution_status='review') then 'review'
  when exists(select 1 from public.auction_program_lots where program_id=p_program and execution_status in('opening','open','closing','closed')) then 'running'
  else status end,updated_at=now() where id=p_program and status not in('cancelled','cancelling');
end $$;

revoke all on function public.request_poll_approval(uuid,text),
 public.ack_auction_program(uuid,text,text),
 public.record_auction_program_execution(uuid,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.request_poll_approval(uuid,text),
 public.ack_auction_program(uuid,text,text),
 public.record_auction_program_execution(uuid,text,jsonb,uuid) to service_role;
commit;
