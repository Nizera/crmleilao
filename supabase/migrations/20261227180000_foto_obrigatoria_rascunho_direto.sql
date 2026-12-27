-- Foto obrigatória sem perder foto + publicar rascunho direto (27/12/2026).
-- Causa raiz do dia: o rascunho tinha fotos agent/, catalogo/ (Prizm/Gold,
-- com ?v=) e loyalty-rewards/ (Legends); a tela rejeitava catalogo/loyalty
-- e o clone (programa novo) era rejeitado com "Foto não vinculada" porque
-- auction_program_images só vinculava a foto a UM programa (PK só path).
-- Resultado: re-upload de todas as fotos e rascunho intermediário sem foto.
-- Além disso, publicação cancelada antes da abertura não tinha volta:
-- status cancelled/review era recusado pelo save e a tela não abria o
-- formulário, forçando clonar a programação.
-- Esta migration: (1) foto pode vincular a vários programas (clone sem
-- re-upload, vínculo criado no save); (2) salvar/reordenar/editar nunca
-- apaga foto já salva do mesmo lote nem final_image_path; (3) publicar sem
-- foto bloqueia listando os lotes; (4) cancelado/revisão que nunca abriu
-- volta a rascunho e publica direto no mesmo id.
begin;
alter table public.auction_program_images drop constraint if exists auction_program_images_pkey;
alter table public.auction_program_images add primary key(path,program_id);

CREATE OR REPLACE FUNCTION public.save_auction_program(p_id uuid, p_revision integer, p_header jsonb, p_lots jsonb, p_publish boolean, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare p public.auction_programs%rowtype; item jsonb; pos integer:=0; manifest jsonb;
 v_reopen boolean:=false; v_existing jsonb:='{}'::jsonb; v_old jsonb; v_engine text; v_missing text;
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
  -- Cancelada antes de abrir ou erro do agente na publicação: reabre como
  -- rascunho no mesmo id. Se algum lote abriu/teve lance/virou arremate,
  -- ou há comando publish/cancel ainda pendente, não reabre.
  v_reopen:=p.status in('cancelled','review')
   and not exists(select 1 from public.auction_program_lots l where l.program_id=p_id
     and (l.execution_status not in('scheduled','cancelled') or l.leader_cents is not null
       or l.crm_lot_id is not null or l.opened_at is not null))
   and not exists(select 1 from public.auction_program_commands c where c.program_id=p_id
     and c.status='pending' and c.kind in('publish','cancel'));
  if p.status='cancelling' then raise exception 'O cancelamento ainda não foi confirmado pelo agente. Aguarde a confirmação para publicar de novo.';end if;
  if p.status<>'draft' and not v_reopen then raise exception 'A programação já foi enviada ao agente. Não pode ser alterada.';end if;
  if p.revision<>p_revision then raise exception 'Outro administrador alterou este rascunho. Recarregue antes de salvar.';end if;
  update public.auction_programs set title=p_header->>'title',starts_at=v_starts_at,modality=v_modality,ends_at=v_ends_at,
   status='draft',error_code=null,pause_state='running',approval_state='none',
   revision=revision+1,updated_at=now() where id=p_id returning * into p;
 else
  if p_revision<>0 then raise exception 'Rascunho não encontrado.';end if;
  insert into public.auction_programs(id,title,starts_at,modality,ends_at,instance,group_jid,source,external_id,created_by)
   values(p_id,p_header->>'title',v_starts_at,v_modality,v_ends_at,p_header->>'instance',p_header->>'groupJid',
    p_header->>'source',p_header->>'externalId',p_actor) returning * into p;
 end if;
 if jsonb_typeof(p_lots)<>'array' or jsonb_array_length(p_lots)>200 then raise exception 'Informe até 200 lotes.';end if;
 -- Foto já salva do mesmo lote nunca se perde ao reordenar/editar: guarda
 -- image_paths/image_path/final_image_path por id antes de recriar os lotes.
 select coalesce(jsonb_object_agg(l.id::text,jsonb_build_object(
   'images',coalesce(nullif(l.image_paths,'{}'::text[]),
     case when l.image_path is not null then array[l.image_path] else '{}'::text[] end),
   'final',l.final_image_path)),'{}'::jsonb) into v_existing
  from public.auction_program_lots l where l.program_id=p_id;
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
  v_old:=v_existing->(item->>'id');
  if cardinality(v_images)=0 and v_old is not null and jsonb_array_length(coalesce(v_old->'images','[]'::jsonb))>0 then
   v_images:=array(select jsonb_array_elements_text(v_old->'images'));
  end if;
  if exists(select 1 from unnest(v_images) x where x !~
    '^((programming|agent)/[\w-]+/[\w.-]+|catalogo/[\w-]+/[\w.-]+(\?v=[\w.-]+)?|loyalty-rewards/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[\w.-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[\w.-]+)$')
   then raise exception 'Foto inválida no lote %. Confira a foto desse lote antes de salvar.',pos;end if;
  -- Foto aceita se já vinculada a qualquer programação (clone/reordenar sem
  -- re-upload), se é do catálogo (Variedades/Prizm/Gold/Legends) ou se já
  -- estava num lote de outra programação. O vínculo com este programa é
  -- criado aqui; path inventado continua recusado.
  if exists(select 1 from unnest(v_images) x
    where not exists(select 1 from public.auction_program_images i where i.path=x and i.cleaned_at is null)
    and not exists(select 1 from public.catalogo_figurinhas c
      where c.ativo and c.imagem_url like '%/lot-images/'||x)
    and not exists(select 1 from public.auction_program_lots l
      where l.image_path=x or x=any(coalesce(l.image_paths,'{}'::text[])) or l.final_image_path=x))
   then raise exception 'Foto não vinculada a esta programação (lote %). Anexe a foto nesse lote antes de salvar.',pos;end if;
  insert into public.auction_program_images(path,program_id)
   select x,p_id from unnest(v_images) x on conflict(path,program_id) do nothing;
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
  v_engine:=coalesce(nullif(item->>'engineLotId',''),p_id::text||'-'||pos);
  if exists(select 1 from public.auction_program_lots l where l.engine_lot_id=v_engine and l.program_id<>p_id) then
   v_engine:=p_id::text||'-'||pos;
  end if;
  insert into public.auction_program_lots(id,program_id,position,title,description,image_path,image_paths,final_image_path,start_cents,increment_cents,buy_now_cents,option_cents,engine_lot_id,catalogo_ids)
   values((item->>'id')::uuid,p_id,pos,item->>'title',coalesce(item->>'description',''),v_images[1],v_images,
    nullif(v_old->>'final',''),v_start,v_increment,v_buy_now,v_options,v_engine,
    coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(item->'catalogoIds','[]'::jsonb)) x
      where exists(select 1 from public.catalogo_figurinhas c where c.id=x::uuid)),'{}'::uuid[]));
 end loop;
 if p_publish then
  if p.starts_at<=now() then raise exception 'Escolha um horário futuro.';end if;
  if pos=0 then raise exception 'Inclua ao menos um lote antes de publicar.';end if;
  select string_agg(lpad(l.position::text,2,'0')||' — '||l.title,'; ' order by l.position) into v_missing
   from public.auction_program_lots l where l.program_id=p_id and l.image_path is null;
  if v_missing is not null then raise exception 'Foto obrigatória nos lotes: %. Anexe a foto desses lotes antes de publicar.',v_missing;end if;
  -- Comando pendente de publicação anterior cancelada não pode matar esta.
  update public.auction_program_commands set status='cancelled' where program_id=p_id and status='pending';
  update public.auction_programs set status='pending' where id=p_id;
  select jsonb_build_object('id',p.id,'title',p.title,'startsAt',p.starts_at,'modality',p.modality,'endsAt',p.ends_at,'source',p.source,'lots',jsonb_agg(
   jsonb_build_object('id',l.engine_lot_id,'programLotId',l.id,'number',l.position,'title',l.title,'description',l.description,
    'imagePath',l.image_path,'imagePaths',coalesce(l.image_paths,case when l.image_path is null then '{}'::text[] else array[l.image_path] end),'startCents',l.start_cents,'incrementCents',l.increment_cents,'buyNowCents',l.buy_now_cents,'optionCents',l.option_cents) order by l.position))
   into manifest from public.auction_program_lots l where l.program_id=p_id;
  insert into public.auction_program_commands(program_id,revision,kind,manifest) values(p_id,p.revision,'publish',manifest);
 end if;
 insert into public.auction_program_audit(program_id,actor,action,detail) values(p_id,p_actor,case when p_publish then 'publish' else 'save' end,jsonb_build_object('revision',p.revision));
 return jsonb_build_object('id',p.id,'revision',p.revision,'status',case when p_publish then 'pending' else 'draft' end);
end $function$
;

revoke all on function public.save_auction_program(uuid,integer,jsonb,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.save_auction_program(uuid,integer,jsonb,jsonb,boolean,text) to service_role;
commit;
