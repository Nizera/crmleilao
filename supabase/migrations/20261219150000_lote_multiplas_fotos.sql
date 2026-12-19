-- Múltiplas fotos por lote na Programação (aditivo).
-- image_path continua sendo a primeira foto (capa/compatibilidade);
-- image_paths guarda todas, na ordem, e o manifesto leva imagePaths.
begin;
alter table public.auction_program_lots
 add column if not exists image_paths text[] not null default '{}'
 check(cardinality(image_paths)<=10);
update public.auction_program_lots
 set image_paths=array[image_path]
 where image_path is not null and cardinality(image_paths)=0;

create or replace function public.save_auction_program(p_id uuid,p_revision integer,p_header jsonb,p_lots jsonb,p_publish boolean,p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.auction_programs%rowtype; item jsonb; pos integer:=0; manifest jsonb;
 v_starts_at timestamptz; v_modality text; v_ends_at timestamptz;
 v_found boolean; v_images text[]; v_start integer; v_increment integer; v_buy_now integer; v_options integer[];
begin
 select * into p from public.auction_programs where id=p_id for update; v_found:=found;
 -- Header antigo (sem modality/endsAt) preserva o rascunho; novo programa nasce 'text'.
 v_starts_at:=(p_header->>'startsAt')::timestamptz;
 v_modality:=coalesce(p_header->>'modality',p.modality,'text');
 v_ends_at:=case when p_header ? 'endsAt' then nullif(p_header->>'endsAt','')::timestamptz else p.ends_at end;
 if v_modality not in('text','poll') then raise exception 'Escolha a modalidade: texto ou enquete.';end if;
 if v_modality='poll' and (v_ends_at is null or v_ends_at<=v_starts_at or v_ends_at>v_starts_at+interval '7 days') then
  raise exception 'Na enquete, informe o encerramento após o início, em até 7 dias.';
 end if;
 if v_modality='text' and v_ends_at is not null then
  raise exception 'O encerramento só se aplica à enquete. Na modalidade texto, deixe-o vazio.';
 end if;
 if v_found then
  if p.status<>'draft' then raise exception 'A programação já foi enviada ao agente. Não pode ser alterada.';end if;
  if p.revision<>p_revision then raise exception 'Outro administrador alterou este rascunho. Recarregue antes de salvar.';end if;
  update public.auction_programs set title=p_header->>'title',starts_at=v_starts_at,modality=v_modality,ends_at=v_ends_at,
   revision=revision+1,updated_at=now() where id=p_id returning * into p;
 else
  if p_revision<>0 then raise exception 'Rascunho não encontrado.';end if;
  insert into public.auction_programs(id,title,starts_at,modality,ends_at,instance,group_jid,source,external_id,created_by)
   values(p_id,p_header->>'title',v_starts_at,v_modality,v_ends_at,p_header->>'instance',p_header->>'groupJid',
    p_header->>'source',p_header->>'externalId',p_actor) returning * into p;
 end if;
 if jsonb_typeof(p_lots)<>'array' or jsonb_array_length(p_lots)>100 then raise exception 'Informe até 100 lotes.';end if;
 delete from public.auction_program_lots where program_id=p_id;
 for item in select * from jsonb_array_elements(p_lots) loop
  pos:=pos+1;
  if item ? 'imagePaths' and jsonb_typeof(item->'imagePaths') not in('array','null') then
   raise exception 'As fotos do lote devem ser uma lista.';
  end if;
  if jsonb_typeof(item->'imagePaths')='array' and jsonb_array_length(item->'imagePaths')>10 then
   raise exception 'Use até 10 fotos por lote.';
  end if;
  v_images:=case when nullif(item->>'imagePath','') is not null then array[item->>'imagePath'] else '{}'::text[] end;
  -- Lista nova manda: preserva a ordem enviada, deduplicando.
  if jsonb_typeof(item->'imagePaths')='array' and jsonb_array_length(item->'imagePaths')>0 then
   v_images:='{}'::text[];
   for v_start in select generate_series(0,jsonb_array_length(item->'imagePaths')-1) loop
    if not (item->'imagePaths'->>v_start = any(v_images)) then v_images:=array_append(v_images,item->'imagePaths'->>v_start);end if;
   end loop;
  end if;
  if exists(select 1 from unnest(v_images) x where not exists(select 1 from public.auction_program_images i
    where i.program_id=p_id and i.path=x and i.cleaned_at is null)) then raise exception 'Foto não vinculada a esta programação.';end if;
  v_start:=(item->>'startCents')::integer;v_increment:=(item->>'incrementCents')::integer;v_buy_now:=(item->>'buyNowCents')::integer;
  if item ? 'optionCents' and jsonb_typeof(item->'optionCents') not in('array','null') then
   raise exception 'As opções da enquete devem ser uma lista de valores.';
  end if;
  if jsonb_typeof(item->'optionCents')='array' and jsonb_array_length(item->'optionCents') not between 2 and 12 then
   raise exception 'A enquete precisa de 2 a 12 opções por lote.';
  end if;
  v_options:=case when jsonb_typeof(item->'optionCents')='array' then
   (select array_agg(x::integer order by ord) from jsonb_array_elements_text(item->'optionCents') with ordinality as t(x,ord)) end;
  if v_modality='poll' then
   if v_options is null or v_options[1]<>v_start or exists(
     select 1 from generate_series(2,cardinality(v_options)) i
     where v_options[i]<=v_options[i-1] or (v_options[i]-v_start)%v_increment<>0) then
    raise exception 'As opções da enquete devem começar no valor inicial, crescer seguindo o incremento e ter de 2 a 12 valores.';
   end if;
   if v_buy_now is not null and v_buy_now<>v_options[cardinality(v_options)] then
    raise exception 'Na enquete, o imediato deve ser a última opção ou ficar desativado.';
   end if;
  elsif v_options is not null then
   raise exception 'As opções só se aplicam à enquete. Na modalidade texto, deixe-as vazias.';
  end if;
  insert into public.auction_program_lots(id,program_id,position,title,description,image_path,image_paths,start_cents,increment_cents,buy_now_cents,option_cents,engine_lot_id)
   values((item->>'id')::uuid,p_id,pos,item->>'title',coalesce(item->>'description',''),v_images[1],v_images,
    v_start,v_increment,v_buy_now,v_options,
    coalesce(item->>'engineLotId',p_id::text||'-'||pos));
 end loop;
 if p_publish then
  if p.starts_at<=now() then raise exception 'Escolha um horário futuro.';end if;
  if pos=0 or exists(select 1 from public.auction_program_lots where program_id=p_id and image_path is null) then raise exception 'Inclua ao menos um lote com foto em todos os lotes.';end if;
  update public.auction_programs set status='pending' where id=p_id;
  select jsonb_build_object('id',p.id,'title',p.title,'startsAt',p.starts_at,'modality',p.modality,'endsAt',p.ends_at,'source',p.source,'lots',jsonb_agg(
   jsonb_build_object('id',l.engine_lot_id,'programLotId',l.id,'number',l.position,'title',l.title,'description',l.description,
    'imagePath',l.image_path,'imagePaths',coalesce(l.image_paths,case when l.image_path is null then '{}'::text[] else array[l.image_path] end),'startCents',l.start_cents,'incrementCents',l.increment_cents,'buyNowCents',l.buy_now_cents,'optionCents',l.option_cents) order by l.position))
   into manifest from public.auction_program_lots l where l.program_id=p_id;
  insert into public.auction_program_commands(program_id,revision,kind,manifest) values(p_id,p.revision,'publish',manifest);
 end if;
 insert into public.auction_program_audit(program_id,actor,action,detail) values(p_id,p_actor,case when p_publish then 'publish' else 'save' end,jsonb_build_object('revision',p.revision));
 return jsonb_build_object('id',p.id,'revision',p.revision,'status',case when p_publish then 'pending' else 'draft' end);
end $$;

revoke all on function public.save_auction_program(uuid,integer,jsonb,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.save_auction_program(uuid,integer,jsonb,jsonb,boolean,text) to service_role;
commit;
