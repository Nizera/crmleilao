begin;
create table public.auction_programs(
 id uuid primary key, title text not null check(length(title) between 1 and 160),
 starts_at timestamptz not null, instance text not null, group_jid text not null,
 source text not null check(source in('crm','whatsapp')), external_id text,
 created_by text not null, status text not null default 'draft'
 check(status in('draft','pending','scheduled','running','completed','cancelling','cancelled','review')),
 revision integer not null default 1, error_code text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(instance,group_jid,external_id)
);
create unique index auction_programs_one_live on public.auction_programs(instance,group_jid)
 where status in('pending','scheduled','running','cancelling','review');
create index auction_programs_recent on public.auction_programs(created_at desc);
create table public.auction_program_lots(
 id uuid primary key, program_id uuid not null references public.auction_programs(id),
 position integer not null check(position between 1 and 100), title text not null check(length(title) between 1 and 160),
 description text not null default '' check(length(description)<=1200), image_path text,final_image_path text,
 start_cents integer not null check(start_cents>0 and start_cents%100=0),
 increment_cents integer not null check(increment_cents>0 and increment_cents%100=0),
 buy_now_cents integer check(buy_now_cents is null or buy_now_cents>start_cents and (buy_now_cents-start_cents)%increment_cents=0),
 engine_lot_id text not null unique, execution_status text not null default 'scheduled',
 opened_at timestamptz, cutoff timestamptz, closed_at timestamptz, close_reason text,
 leader_cents integer, offered_cents integer, crm_lot_id uuid references public.lots(id),
 sync_status text not null default 'pending', image_cleaned_at timestamptz,
 updated_at timestamptz not null default now(), unique(program_id,position)
);
create index auction_program_lots_parent on public.auction_program_lots(program_id,position);
create table public.auction_program_commands(
 id uuid primary key default gen_random_uuid(), program_id uuid not null references public.auction_programs(id),
 revision integer not null, kind text not null check(kind in('publish','cancel')),
 status text not null default 'pending' check(status in('pending','received','cancelled','review')),
 manifest jsonb not null, worker_id text, error_code text,
 created_at timestamptz not null default now(), received_at timestamptz, unique(program_id,revision,kind)
);
create index auction_program_commands_pending on public.auction_program_commands(created_at) where status='pending';
create table public.auction_program_images(
 path text primary key, program_id uuid not null references public.auction_programs(id),
 created_at timestamptz not null default now(), cleaned_at timestamptz
);
create index auction_program_images_parent on public.auction_program_images(program_id);
create table public.auction_program_audit(
 id bigint generated always as identity primary key, program_id uuid not null references public.auction_programs(id),
 actor text not null, action text not null, detail jsonb not null default '{}', created_at timestamptz not null default now()
);
create table public.auction_agent_heartbeat(
 instance text primary key, group_jid text not null, last_seen timestamptz not null default now(), paused boolean not null default false
);
alter table public.auction_programs enable row level security;
alter table public.auction_program_lots enable row level security;
alter table public.auction_program_commands enable row level security;
alter table public.auction_program_images enable row level security;
alter table public.auction_program_audit enable row level security;
alter table public.auction_agent_heartbeat enable row level security;
revoke all on public.auction_programs,public.auction_program_lots,public.auction_program_commands,
 public.auction_program_images,public.auction_program_audit,public.auction_agent_heartbeat from public,anon,authenticated;
grant all on public.auction_programs,public.auction_program_lots,public.auction_program_commands,
 public.auction_program_images,public.auction_program_audit,public.auction_agent_heartbeat to service_role;
grant usage,select on sequence public.auction_program_audit_id_seq to service_role;
grant select on public.auction_programs,public.auction_program_lots,public.auction_agent_heartbeat to authenticated;
create policy program_admin_read on public.auction_programs for select to authenticated using(public.is_admin());
create policy program_lots_admin_read on public.auction_program_lots for select to authenticated using(public.is_admin());
create policy agent_admin_read on public.auction_agent_heartbeat for select to authenticated using(public.is_admin());

create function public.save_auction_program(p_id uuid,p_revision integer,p_header jsonb,p_lots jsonb,p_publish boolean,p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.auction_programs%rowtype; item jsonb; pos integer:=0; manifest jsonb;
begin
 select * into p from public.auction_programs where id=p_id for update;
 if found then
  if p.status<>'draft' then raise exception 'A programação já foi enviada ao agente. Não pode ser alterada.';end if;
  if p.revision<>p_revision then raise exception 'Outro administrador alterou este rascunho. Recarregue antes de salvar.';end if;
  update public.auction_programs set title=p_header->>'title',starts_at=(p_header->>'startsAt')::timestamptz,
   revision=revision+1,updated_at=now() where id=p_id returning * into p;
 else
  if p_revision<>0 then raise exception 'Rascunho não encontrado.';end if;
  insert into public.auction_programs(id,title,starts_at,instance,group_jid,source,external_id,created_by)
   values(p_id,p_header->>'title',(p_header->>'startsAt')::timestamptz,p_header->>'instance',p_header->>'groupJid',
    p_header->>'source',p_header->>'externalId',p_actor) returning * into p;
 end if;
 if jsonb_typeof(p_lots)<>'array' or jsonb_array_length(p_lots)>100 then raise exception 'Informe até 100 lotes.';end if;
 delete from public.auction_program_lots where program_id=p_id;
 for item in select * from jsonb_array_elements(p_lots) loop
  pos:=pos+1;
  if nullif(item->>'imagePath','') is not null and not exists(select 1 from public.auction_program_images i
    where i.program_id=p_id and i.path=item->>'imagePath' and i.cleaned_at is null) then raise exception 'Foto não vinculada a esta programação.';end if;
  insert into public.auction_program_lots(id,program_id,position,title,description,image_path,start_cents,increment_cents,buy_now_cents,engine_lot_id)
   values((item->>'id')::uuid,p_id,pos,item->>'title',coalesce(item->>'description',''),nullif(item->>'imagePath',''),
    (item->>'startCents')::integer,(item->>'incrementCents')::integer,(item->>'buyNowCents')::integer,
    coalesce(item->>'engineLotId',p_id::text||'-'||pos));
 end loop;
 if p_publish then
  if p.starts_at<=now() then raise exception 'Escolha um horário futuro.';end if;
  if pos=0 or exists(select 1 from public.auction_program_lots where program_id=p_id and image_path is null) then raise exception 'Inclua ao menos um lote com foto em todos os lotes.';end if;
  update public.auction_programs set status='pending' where id=p_id;
  select jsonb_build_object('id',p.id,'title',p.title,'startsAt',p.starts_at,'source',p.source,'lots',jsonb_agg(
   jsonb_build_object('id',l.engine_lot_id,'programLotId',l.id,'number',l.position,'title',l.title,'description',l.description,
    'imagePath',l.image_path,'startCents',l.start_cents,'incrementCents',l.increment_cents,'buyNowCents',l.buy_now_cents) order by l.position))
   into manifest from public.auction_program_lots l where l.program_id=p_id;
  insert into public.auction_program_commands(program_id,revision,kind,manifest) values(p_id,p.revision,'publish',manifest);
 end if;
 insert into public.auction_program_audit(program_id,actor,action,detail) values(p_id,p_actor,case when p_publish then 'publish' else 'save' end,jsonb_build_object('revision',p.revision));
 return jsonb_build_object('id',p.id,'revision',p.revision,'status',case when p_publish then 'pending' else 'draft' end);
end $$;

create function public.cancel_auction_program(p_id uuid,p_revision integer,p_actor text) returns void
language plpgsql security invoker set search_path='' as $$
declare p public.auction_programs%rowtype;
begin
 select * into strict p from public.auction_programs where id=p_id for update;
 if p.status='cancelled' then return;end if;
 if p.revision<>p_revision or p.status not in('draft','pending','scheduled','review') then raise exception 'A programação mudou ou já iniciou. Recarregue a página.';end if;
 if p.status='draft' then
  update public.auction_programs set status='cancelled',revision=revision+1,updated_at=now() where id=p_id;
  update public.auction_program_lots set execution_status='cancelled',sync_status='synced' where program_id=p_id;
  insert into public.auction_program_audit(program_id,actor,action)values(p_id,p_actor,'draft_cancelled');return;
 end if;
 update public.auction_programs set status='cancelling',revision=revision+1,updated_at=now() where id=p_id;
 update public.auction_program_commands set status='cancelled' where program_id=p_id and status='pending';
 insert into public.auction_program_commands(program_id,revision,kind,manifest) values(p_id,p.revision+1,'cancel',jsonb_build_object('id',p_id));
 insert into public.auction_program_audit(program_id,actor,action) values(p_id,p_actor,'cancel_requested');
end $$;

create function public.ack_auction_program(p_command uuid,p_worker text,p_error text default null) returns void
language plpgsql security invoker set search_path='' as $$
declare c public.auction_program_commands%rowtype;
begin
 select * into strict c from public.auction_program_commands where id=p_command for update;
 if c.status<>'pending' then return;end if;
 update public.auction_program_commands set status=case when p_error is null then 'received' else 'review' end,
  received_at=now(),worker_id=p_worker,error_code=p_error where id=c.id;
 update public.auction_programs set status=case when p_error is not null then 'review'
  when c.kind='cancel' then 'cancelled' when status='pending' then 'scheduled' else status end,error_code=p_error,updated_at=now() where id=c.program_id;
 if c.kind='cancel' and p_error is null then update public.auction_program_lots set execution_status='cancelled',sync_status='synced' where program_id=c.program_id;end if;
 insert into public.auction_program_audit(program_id,actor,action,detail) values(c.program_id,p_worker,'command_ack',jsonb_build_object('command',c.id,'error',p_error));
end $$;

create function public.record_auction_program_execution(p_program uuid,p_engine text,p_state jsonb,p_lot uuid default null) returns void
language plpgsql security invoker set search_path='' as $$
declare current_status text; next_status text;
begin
 select execution_status into current_status from public.auction_program_lots where program_id=p_program and engine_lot_id=p_engine for update;
 if not found then raise exception 'Lote fora da programação.';end if;
 next_status:=p_state->>'status';
 if next_status not in('scheduled','opening','open','closing','closed','cancelled','interrupted') then raise exception 'Estado inválido.';end if;
 if current_status in('closed','cancelled') and next_status<>current_status then return;end if;
 update public.auction_program_lots set execution_status=next_status,opened_at=(p_state->>'openedAt')::timestamptz,
  cutoff=(p_state->>'cutoff')::timestamptz,closed_at=(p_state->>'closedAt')::timestamptz,close_reason=p_state->>'closeReason',
  leader_cents=(p_state->'winner'->>'cents')::integer,offered_cents=(p_state->'winner'->>'offeredCents')::integer,
  crm_lot_id=coalesce(crm_lot_id,p_lot),final_image_path=case when p_lot is not null then p_state->>'imagePath' else final_image_path end,
  sync_status=coalesce(p_state->>'syncState','synced'),updated_at=now()
  where program_id=p_program and engine_lot_id=p_engine;
 update public.auction_programs set status=case
  when not exists(select 1 from public.auction_program_lots where program_id=p_program and
   (execution_status not in('closed','cancelled') or sync_status in('pending','review'))) then 'completed'
  when exists(select 1 from public.auction_program_lots where program_id=p_program and execution_status in('opening','open','closing','closed')) then 'running'
  else status end,updated_at=now() where id=p_program and status<>'cancelled';
end $$;
revoke all on function public.save_auction_program(uuid,integer,jsonb,jsonb,boolean,text),
 public.cancel_auction_program(uuid,integer,text),public.ack_auction_program(uuid,text,text),
 public.record_auction_program_execution(uuid,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.save_auction_program(uuid,integer,jsonb,jsonb,boolean,text),
 public.cancel_auction_program(uuid,integer,text),public.ack_auction_program(uuid,text,text),
 public.record_auction_program_execution(uuid,text,jsonb,uuid) to service_role;
commit;
