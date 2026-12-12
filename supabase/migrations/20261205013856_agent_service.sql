begin;
create table public.agent_operator_bindings(
 phone text primary key check(phone ~ '^55[1-9][0-9]{9,10}$'),
 profile_id uuid not null references public.admin_profiles(id) on delete cascade,
 active boolean not null default true,updated_at timestamptz not null default now()
);
create table public.agent_service_operations(
 id uuid primary key default gen_random_uuid(),request_key text not null unique,
 phone text not null references public.agent_operator_bindings(phone),profile_id uuid not null references public.admin_profiles(id),
 kind text not null check(kind in('create_lot','edit_lot','cancel_lot','edit_customer','create_raffle','publish_raffle')),
 payload jsonb not null,preview text not null,token_hash text not null,
 status text not null default 'pending' check(status in('pending','executed','cancelled')),
 expires_at timestamptz not null default now()+interval '5 minutes',result jsonb,
 created_at timestamptz not null default now(),executed_at timestamptz
);
create index agent_service_operations_actor on public.agent_service_operations(phone,created_at desc);
create table public.agent_service_media(
 id uuid primary key default gen_random_uuid(),request_key text not null unique,phone text not null,
 path text not null,created_at timestamptz not null default now()
);
create table public.agent_access_deliveries(
 id uuid primary key default gen_random_uuid(),request_key text not null unique,customer_id uuid not null references public.customers(id),
 invite_id uuid references public.customer_invites(id),status text not null default 'pending'
 check(status in('pending','sent','uncertain','failed')),created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create index agent_access_deliveries_customer on public.agent_access_deliveries(customer_id,created_at desc);
create table public.agent_service_cases(
 id uuid primary key default gen_random_uuid(),request_key text not null unique,phone text not null,
 customer_id uuid references public.customers(id),summary text not null check(length(summary) between 1 and 1000),
 status text not null default 'open' check(status in('open','resolved')),created_at timestamptz not null default now()
);
alter table public.agent_operator_bindings enable row level security;
alter table public.agent_service_operations enable row level security;
alter table public.agent_service_media enable row level security;
alter table public.agent_access_deliveries enable row level security;
alter table public.agent_service_cases enable row level security;
revoke all on public.agent_operator_bindings,public.agent_service_operations,public.agent_service_media,public.agent_access_deliveries,public.agent_service_cases from public,anon,authenticated;
grant all on public.agent_operator_bindings,public.agent_service_operations,public.agent_service_media,public.agent_access_deliveries,public.agent_service_cases to service_role;
grant select on public.agent_operator_bindings,public.agent_service_cases to authenticated;
grant insert,update on public.agent_operator_bindings to authenticated;
create policy bindings_owner_read on public.agent_operator_bindings for select to authenticated using(public.is_owner());
create policy bindings_owner_insert on public.agent_operator_bindings for insert to authenticated with check(public.is_owner());
create policy bindings_owner_update on public.agent_operator_bindings for update to authenticated using(public.is_owner()) with check(public.is_owner());
create policy service_cases_admin on public.agent_service_cases for select to authenticated using(public.is_admin());

-- Optional private provisioning. No operator identities are stored in this repository.
-- Set app.agent_operator_bindings to a JSON array of {phone,name} before applying.
-- Missing configuration creates no bindings. Never change existing profile roles.
do $$
declare operator record; profile uuid; matches integer;
begin
 for operator in select * from jsonb_to_recordset(coalesce(nullif(current_setting('app.agent_operator_bindings',true),''),'[]')::jsonb) as v(phone text,name text) loop
  select count(*),min(id::text)::uuid into matches,profile from public.admin_profiles where name=operator.name;
  if matches<>1 then raise exception 'Confirme o perfil único de % antes de ativar os vínculos.',operator.name;end if;
  insert into public.agent_operator_bindings(phone,profile_id)values(operator.phone,profile);
 end loop;
end $$;

-- Shared creation core; the browser wrapper retains its existing session guard.
create function public.create_raffle_draft_for_actor(p_data jsonb,p_actor uuid) returns uuid
language plpgsql security invoker set search_path='' as $$
declare rid uuid;
begin
 if not exists(select 1 from public.admin_profiles where id=p_actor and role in('owner','staff')) then raise exception 'Acesso negado.' using errcode='42501';end if;
 insert into public.raffle_campaigns(title,description,total_numbers,unit_price,selection_mode,draw_method,draw_rules,shipping_date,image_url,hide_winning_numbers,min_quantity,max_quantity,created_by)
 values(p_data->>'title',p_data->>'description',(p_data->>'total_numbers')::integer,(p_data->>'unit_price')::numeric,
 p_data->>'selection_mode',p_data->>'draw_method',p_data->>'draw_rules',(p_data->>'shipping_date')::date,
 coalesce(p_data->>'image_url',''),coalesce((p_data->>'hide_winning_numbers')::boolean,false),
 (p_data->>'min_quantity')::integer,(p_data->>'max_quantity')::integer,p_actor) returning id into rid;
 insert into public.raffle_events(campaign_id,actor,action)values(rid,p_actor,'Campanha criada em rascunho');return rid;
end $$;
create or replace function public.save_raffle_campaign(p_data jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
begin
 if not public.has_staff_write() then raise exception 'Acesso negado.' using errcode='42501';end if;
 return public.create_raffle_draft_for_actor(p_data,auth.uid());
end $$;
revoke all on function public.save_raffle_campaign(jsonb) from public,anon;
grant execute on function public.save_raffle_campaign(jsonb) to authenticated;

create function public.issue_agent_access(p_customer uuid,p_request text,p_token text,p_hash text,p_explicit boolean default false)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare c public.customers%rowtype; i public.customer_invites%rowtype; d public.agent_access_deliveries%rowtype;
begin
 select * into strict c from public.customers where id=p_customer for update;
 if c.auth_user_id is not null then return jsonb_build_object('state','active');end if;
 select * into d from public.agent_access_deliveries where request_key=p_request;
 if found then
  select * into i from public.customer_invites where id=d.invite_id;
  if d.status='pending' and i.expires_at>now() and i.used_at is null then return jsonb_build_object('state','pending','deliveryId',d.id,'inviteToken',i.token);end if;
  return jsonb_build_object('state',d.status);
 end if;
 if exists(select 1 from public.agent_access_deliveries where customer_id=c.id and
   ((not p_explicit and status in('pending','uncertain')) or created_at>now()-case when p_explicit then interval '60 seconds' else interval '1 day' end)) then return jsonb_build_object('state','already_prepared');end if;
 select * into i from public.customer_invites where customer_id=c.id and used_at is null and expires_at>now() order by created_at desc limit 1;
 if not found then
  insert into public.customer_invites(customer_id,token,token_hash,expires_at) values(c.id,p_token,p_hash,now()+interval '7 days') returning * into i;
 end if;
 insert into public.agent_access_deliveries(request_key,customer_id,invite_id)values(p_request,c.id,i.id) returning * into d;
 return jsonb_build_object('state','pending','deliveryId',d.id,'inviteToken',i.token);
end $$;

create function public.execute_agent_operation(p_id uuid,p_phone text,p_hash text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare op public.agent_service_operations%rowtype; actor uuid; data jsonb; outcome jsonb; target public.lots%rowtype;
 client public.customers%rowtype; item_id uuid; code text; candidate text; candidates text[]; weekday integer; all_winners boolean;
begin
 select b.profile_id into actor from public.agent_operator_bindings b join public.admin_profiles a on a.id=b.profile_id
 where b.phone=p_phone and b.active and a.role in('owner','staff');
 if actor is null then raise exception 'Seu perfil não permite esta operação.' using errcode='42501';end if;
 select * into strict op from public.agent_service_operations where id=p_id for update;
 if op.phone<>p_phone or op.profile_id<>actor or op.token_hash<>p_hash then raise exception 'Confirmação inválida.' using errcode='42501';end if;
 if op.status='executed' then return op.result;end if;
 if op.status<>'pending' or op.expires_at<=now() then raise exception 'A confirmação expirou. Revise a operação novamente.';end if;
 data:=op.payload;
 if op.kind='create_lot' then
  select shipping_weekday into weekday from public.app_settings limit 1;
  if weekday<>(data->>'shippingWeekday')::integer then raise exception 'A configuração de envio mudou. Revise a operação.';end if;
  if data->>'customerId' is not null then
   select * into strict client from public.customers where id=(data->>'customerId')::uuid for update;
   if client.updated_at<>(data->>'customerUpdatedAt')::timestamptz then raise exception 'O cadastro do cliente mudou. Revise a operação.';end if;
   candidates:=array[client.phone_e164];
  else
   select array_agg(value) into candidates from jsonb_array_elements_text(data->'candidates');
  end if;
  outcome:=public.import_agent_auction_lot('agent-operation:'||op.id::text,jsonb_build_object('title',data->>'title',
    'description',data->>'description','imagePath',data->>'imagePath','openedAt',(data->>'auctionDate')||'T12:00:00-03:00',
    'status','closed','winner',jsonb_build_object('cents',(data->>'amountCents')::integer)),candidates,data->>'inviteToken',data->>'inviteHash');
  if outcome->>'state'<>'registered' then raise exception 'O cadastro precisa de revisão antes de registrar o lote.';end if;
  item_id:=(outcome->>'lotId')::uuid;
  update public.lots set created_by=actor where id=item_id;
  if data->>'customerName' is not null then update public.customers set name=data->>'customerName' where id=(select customer_id from public.lots where id=item_id) and name is null;end if;
  outcome:=jsonb_build_object('kind',op.kind,'id',item_id,'code',outcome->>'code','customerId',(select customer_id from public.lots where id=item_id));
 elsif op.kind in('edit_lot','cancel_lot') then
  select * into strict target from public.lots where id=(data->>'targetId')::uuid for update;
  if target.updated_at<>(data->>'expectedUpdatedAt')::timestamptz then raise exception 'O lote mudou. Revise a alteração.';end if;
  if target.status<>'pending_payment' or target.charge_id is not null or target.paid_at is not null or target.shipped_at is not null or target.moved_at is not null
    or target.auction_voucher_id is not null or target.voucher_amount>0
    or exists(select 1 from public.lot_items where lot_id=target.id)
    or exists(select 1 from public.shipment_lots where lot_id=target.id) then raise exception 'Este lote possui pagamento, estoque ou envio vinculado. Use o fluxo completo no painel.';end if;
  if op.kind='cancel_lot' then update public.lots set status='cancelled' where id=target.id;
  else update public.lots set title=coalesce(data->>'title',title),description=coalesce(data->>'description',description),
   arremate_value=coalesce((data->>'amountCents')::numeric/100,arremate_value) where id=target.id;end if;
  outcome:=jsonb_build_object('kind',op.kind,'id',target.id,'code',target.code);
 elsif op.kind='edit_customer' then
  select * into strict client from public.customers where id=(data->>'targetId')::uuid for update;
  if client.updated_at<>(data->>'expectedUpdatedAt')::timestamptz then raise exception 'O cadastro mudou. Revise a alteração.';end if;
  update public.customers set name=coalesce(data->>'name',name),email=coalesce(data->>'email',email) where id=client.id;
  outcome:=jsonb_build_object('kind',op.kind,'id',client.id);
 elsif op.kind='create_raffle' then
  item_id:=public.create_raffle_draft_for_actor(data->'raffle',actor);
  if nullif(data->>'prizeTitle','') is not null then insert into public.raffle_prizes(campaign_id,title,kind)values(item_id,data->>'prizeTitle','main');end if;
  outcome:=jsonb_build_object('kind',op.kind,'id',item_id,'status','draft');
 elsif op.kind='publish_raffle' then
  perform 1 from public.raffle_campaigns where id=(data->>'targetId')::uuid for update;
  if to_regclass('public.raffle_all_winners') is not null then
   execute 'select exists(select 1 from public.raffle_all_winners where campaign_id=$1)' into all_winners using(data->>'targetId')::uuid;
   if all_winners then raise exception 'Todos ganham continua restrito ao fluxo de teste local.';end if;
  end if;
  if not exists(select 1 from public.raffle_campaigns where id=(data->>'targetId')::uuid and status in('draft','paused')
   and archived_at is null and coalesce(to_jsonb(raffle_campaigns)->>'campaign_format','traditional')='traditional' and to_jsonb(raffle_campaigns)=data->'expectedCampaign')
   then raise exception 'A rifa mudou ou este formato não está disponível para publicação pelo agente.';end if;
  if not exists(select 1 from public.raffle_prizes where campaign_id=(data->>'targetId')::uuid and kind='main')then raise exception 'Cadastre o prêmio principal antes de publicar.';end if;
  update public.raffle_campaigns set status='open' where id=(data->>'targetId')::uuid;
  insert into public.raffle_events(campaign_id,actor,action)values((data->>'targetId')::uuid,actor,'open');
  outcome:=jsonb_build_object('kind',op.kind,'id',data->>'targetId','status','open');
 else raise exception 'Operação indisponível.';end if;
 update public.agent_service_operations set status='executed',executed_at=now(),result=outcome where id=op.id;
 return outcome;
end $$;

create function public.agent_service_report(p_customer uuid,p_topic text,p_from date default null,p_to date default null,
 p_page integer default 1,p_status text default null,p_query text default '',p_admin_phone text default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare report jsonb;offset_rows integer:=greatest(0,least(p_page,1000)-1)*10;
begin
 if p_customer is null or p_admin_phone is not null then
  if not exists(select 1 from public.agent_operator_bindings b join public.admin_profiles a on a.id=b.profile_id where b.phone=p_admin_phone and b.active)then raise exception 'Acesso negado.' using errcode='42501';end if;
 end if;
 if p_from>p_to then raise exception 'O período inicial deve vir antes do final.';end if;
 if p_topic in('lots','pending')then
  with filtered as(select l.code,l.title,l.arremate_value,l.status,l.auction_date,l.payment_due_at,c.name customer_name
   from public.lots l join public.customers c on c.id=l.customer_id where(p_customer is null or l.customer_id=p_customer)
    and(p_from is null or l.auction_date>=p_from)and(p_to is null or l.auction_date<=p_to)
    and(coalesce(p_query,'')='' or l.title ilike '%'||p_query||'%' or l.code ilike '%'||p_query||'%' or(p_admin_phone is not null and c.name ilike '%'||p_query||'%'))
    and(case when p_status='overdue' then l.status='pending_payment' and l.payment_due_at<now() and l.pix_paused_at is null
     when p_topic='pending' or p_status='pending' then l.status='pending_payment'
     when p_status='paid' then l.status in('paid','shipped','delivered')when p_status='delivered' then l.status='delivered'else true end))
  select jsonb_build_object('count',count(*),'amount',coalesce(sum(arremate_value)filter(where status<>'cancelled'),0),
   'pendingAmount',coalesce(sum(arremate_value)filter(where status='pending_payment'),0),
   'items',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb)from(select * from filtered order by auction_date desc,code limit 10 offset offset_rows)t)) into report from filtered;
 elsif p_topic='payments' then
  with filtered as(select c.code,c.amount,c.status,c.paid_at,c.expires_at,c.created_at,cu.name customer_name
   from public.charges c join public.customers cu on cu.id=c.customer_id where(p_customer is null or c.customer_id=p_customer)
   and(coalesce(p_query,'')=''or c.code ilike '%'||p_query||'%'or(p_admin_phone is not null and(cu.name ilike '%'||p_query||'%'or cu.phone_e164 ilike '%'||p_query||'%')))
   and(p_from is null or (case when p_status='paid' then c.paid_at else c.created_at end at time zone 'America/Sao_Paulo')::date>=p_from)
   and(p_to is null or (case when p_status='paid' then c.paid_at else c.created_at end at time zone 'America/Sao_Paulo')::date<=p_to)
   and(case when p_status='paid' then c.status='approved' when p_status='pending' then c.status in('pending','in_process') when p_status='overdue' then c.status in('pending','in_process')and c.expires_at<now()else true end))
  select jsonb_build_object('count',count(*),'amount',coalesce(sum(amount)filter(where status='approved'),0),
   'pendingAmount',coalesce(sum(amount)filter(where status in('pending','in_process')),0),
   'items',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb)from(select * from filtered order by created_at desc,code limit 10 offset offset_rows)t))into report from filtered;
 elsif p_topic='shipments' then
  with filtered as(select s.code,s.status,s.batch_date,s.posted_at,s.tracking_code,s.tracking_url,s.carrier,c.name customer_name
   from public.shipments s join public.customers c on c.id=s.customer_id where(p_customer is null or s.customer_id=p_customer)
   and(coalesce(p_query,'')=''or s.code ilike '%'||p_query||'%'or(p_admin_phone is not null and(c.name ilike '%'||p_query||'%'or c.phone_e164 ilike '%'||p_query||'%')))
   and(p_from is null or coalesce((s.posted_at at time zone 'America/Sao_Paulo')::date,s.batch_date)>=p_from)
   and(p_to is null or coalesce((s.posted_at at time zone 'America/Sao_Paulo')::date,s.batch_date)<=p_to)
   and(case when p_status='pending' then s.status in('pending','released')when p_status='posted' then s.status='posted'when p_status='delivered' then s.status='delivered'else true end))
  select jsonb_build_object('count',count(*),'items',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb)from(select * from filtered order by batch_date desc,code limit 10 offset offset_rows)t))into report from filtered;
 elsif p_topic='prizes' then
  with filtered as(select a.number,p.title,r.title campaign_title,a.created_at from public.raffle_awards a
   join public.raffle_prizes p on p.id=a.prize_id join public.raffle_campaigns r on r.id=a.campaign_id
   where(p_customer is null or a.customer_id=p_customer)and(p_from is null or(a.created_at at time zone 'America/Sao_Paulo')::date>=p_from)
   and(p_to is null or(a.created_at at time zone 'America/Sao_Paulo')::date<=p_to))
  select jsonb_build_object('count',count(*),'items',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb)from(select * from filtered order by created_at desc,number limit 10 offset offset_rows)t))into report from filtered;
 elsif p_topic='revenue' and p_admin_phone is not null then
  select jsonb_build_object('sold',coalesce(sum(arremate_value)filter(where status<>'cancelled'),0),
   'pending',coalesce(sum(arremate_value)filter(where status='pending_payment'),0),
   'received',(select coalesce(sum(c.amount),0) from public.charges c where c.status='approved'
    and(p_from is null or(c.paid_at at time zone 'America/Sao_Paulo')::date>=p_from)and(p_to is null or(c.paid_at at time zone 'America/Sao_Paulo')::date<=p_to)),
   'refunded',(select coalesce(sum(c.amount),0)from public.charges c where c.status='refunded'
    and(p_from is null or(c.updated_at at time zone 'America/Sao_Paulo')::date>=p_from)and(p_to is null or(c.updated_at at time zone 'America/Sao_Paulo')::date<=p_to)))into report
   from public.lots where(p_from is null or auction_date>=p_from)and(p_to is null or auction_date<=p_to);
 elsif p_topic='customers' and p_admin_phone is not null then
  select jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb))into report from(select id,name,phone_e164,updated_at from public.customers
   where coalesce(p_query,'')<>'' and(name ilike '%'||p_query||'%' or phone_e164 ilike '%'||p_query||'%')order by name,id limit 10 offset offset_rows)t;
 elsif p_topic='raffles' and p_admin_phone is not null then
  select jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb))into report from(select id,title,status,total_numbers,unit_price,created_at from public.raffle_campaigns
   where(coalesce(p_query,'')=''or title ilike '%'||p_query||'%')and archived_at is null order by created_at desc,id limit 10 offset offset_rows)t;
 elsif p_topic='stock' and p_admin_phone is not null then
  select jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb))into report from(select p.name,s.color,s.qty_on_hand from public.stock_items s join public.players p on p.id=s.player_id
   where coalesce(p_query,'')<>'' and p.name ilike '%'||p_query||'%' order by p.name,s.color limit 10 offset offset_rows)t;
 else raise exception 'Consulta indisponível.';end if;
 return coalesce(report,'{}'::jsonb)||jsonb_build_object('page',p_page,'from',p_from,'to',p_to);
end $$;
revoke all on function public.create_raffle_draft_for_actor(jsonb,uuid),public.issue_agent_access(uuid,text,text,text,boolean),
 public.execute_agent_operation(uuid,text,text),public.agent_service_report(uuid,text,date,date,integer,text,text,text)from public,anon,authenticated;
grant execute on function public.create_raffle_draft_for_actor(jsonb,uuid),public.issue_agent_access(uuid,text,text,text,boolean),
 public.execute_agent_operation(uuid,text,text),public.agent_service_report(uuid,text,date,date,integer,text,text,text)to service_role;
commit;
