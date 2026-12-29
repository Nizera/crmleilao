-- Reserva de estoque na programação do leilão.
--
-- Regra (pedido do Daniel em 2026-12-27: "a programação do estoque deve
-- reservar o saldo do item"):
-- * Item CONTROLADO = já teve saldo lançado (qty_on_hand > 0 alguma vez).
--   Ao salvar a programação (rascunho ou publicada), cada lote ativo com o
--   item em catalogo_ids reserva 1 unidade por referência. Se as reservas
--   ativas passariam do saldo, o salvamento é recusado com mensagem clara:
--   a mesma unidade não entra em dois lotes/programações.
-- * Item SEM saldo lançado (controlado = false, ex.: Variedades com saldo
--   zero) monta lote livre, sem reserva e sem bloqueio. Se um dia o saldo
--   for lançado, o item vira controlado e as referências já montadas passam
--   a contar como reserva (lançar saldo menor que o já montado é permitido,
--   mas nenhum lote novo entra até as referências caberem no saldo).
-- * Liberação é derivada do estado, sem contador para dessincronizar:
--   lote removido no salvamento, lote cancelado, programação cancelada ou
--   lote encerrado SEM arrematante deixam de contar como reserva.
-- * Venda (lote encerrado COM arrematante) consome: baixa qty_on_hand uma
--   única vez na transição para encerrado com líder. Lote sem saldo lançado
--   vendido não baixa nada (saldo nunca fica negativo por venda).
-- * Ajuste manual de saldo não pode deixar item controlado abaixo do já
--   reservado (libere o lote/programação antes).
-- A reserva é calculada dos lotes ativos (catalogo_reservado), não gravada
-- num contador: cancelar/remover/encerrar libera sozinho.
begin;

alter table public.catalogo_estoque
  add column if not exists controlado boolean not null default false;
update public.catalogo_estoque set controlado=true where qty_on_hand>0 and not controlado;
comment on column public.catalogo_estoque.controlado is
  'true quando o item já teve saldo lançado: a programação reserva o saldo e bloqueia exceder. false (ex.: Variedades saldo zero) monta lote livre, sem reserva.';
comment on column public.auction_program_lots.catalogo_ids is
  'Itens do catálogo que compõem o lote. Lote ativo reserva 1 unidade de cada item controlado; venda baixa o saldo, cancelamento/remoção libera.';

create index if not exists auction_program_lots_catalogo_ids_idx
  on public.auction_program_lots using gin (catalogo_ids);

-- Unidades reservadas agora: referências em lotes ativos de programações
-- não canceladas/concluídas. Rascunho já reserva (é ao salvar que reserva).
create or replace function public.catalogo_reservado(p_catalogo_id uuid, p_excluir_lote uuid default null)
returns integer language sql stable security definer set search_path='' as $$
 select coalesce(sum((select count(*) from unnest(l.catalogo_ids) x where x=p_catalogo_id)),0)::integer
 from public.auction_program_lots l
 join public.auction_programs p on p.id=l.program_id
 where l.catalogo_ids @> array[p_catalogo_id]
   and l.execution_status in ('scheduled','opening','open','closing','review','interrupted')
   and p.status not in ('cancelled','completed')
   and (p_excluir_lote is null or l.id<>p_excluir_lote)
$$;

-- Resumo para a tela de Estoque: saldo, reservado e disponível por item.
create or replace function public.catalogo_reservas(p_ids uuid[])
returns table(catalogo_id uuid, qty_on_hand integer, qty_reservado integer,
              qty_disponivel integer, controlado boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 if current_user='authenticated' and not public.is_admin() then
  raise exception 'Sem acesso ao estoque.';
 end if;
 return query
  select c.id, coalesce(e.qty_on_hand,0), public.catalogo_reservado(c.id),
         coalesce(e.qty_on_hand,0)-public.catalogo_reservado(c.id),
         coalesce(e.controlado,false)
  from public.catalogo_figurinhas c
  left join public.catalogo_estoque e on e.catalogo_id=c.id
  where c.id=any(coalesce(p_ids,'{}'::uuid[]));
end $$;

revoke all on function public.catalogo_reservado(uuid,uuid),
  public.catalogo_reservas(uuid[]) from public,anon;
grant execute on function public.catalogo_reservas(uuid[]) to authenticated,service_role;
-- catalogo_reservado é interno (triggers/RPC acima): sem grant direto.

-- Valida a reserva ao montar/salvar e consome na venda.
create or replace function public.auction_program_lot_reserva_estoque()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 ref record; v_status text; v_qty integer; v_controlado boolean;
 v_outros integer; v_codigo text; v_nome text;
 v_ativo boolean := new.execution_status in
   ('scheduled','opening','open','closing','review','interrupted');
 v_vendeu boolean := new.execution_status='closed' and new.leader_cents is not null
   and (tg_op='INSERT' or old.execution_status<>'closed' or old.leader_cents is null);
begin
 if coalesce(cardinality(new.catalogo_ids),0)=0 then return new; end if;
 select status into v_status from public.auction_programs where id=new.program_id;
 if v_status in ('cancelled','completed') then return new; end if;

 -- Trava as linhas de estoque dos itens (ordem fixa) para duas
 -- programações salvas ao mesmo tempo não reservarem a mesma unidade.
 insert into public.catalogo_estoque(catalogo_id)
  select distinct x from unnest(new.catalogo_ids) x
  where exists(select 1 from public.catalogo_figurinhas c where c.id=x)
  on conflict (catalogo_id) do nothing;
 perform 1 from public.catalogo_estoque
  where catalogo_id=any(new.catalogo_ids) order by catalogo_id for update;

 if v_vendeu then
  -- Baixa uma única vez, só do que tinha saldo; nunca abaixo de zero.
  perform set_config('app.consumindo_reserva','1',true);
  for ref in select x as id, count(*)::integer as n
             from unnest(new.catalogo_ids) x group by x loop
   update public.catalogo_estoque
      set qty_on_hand=greatest(0,qty_on_hand-ref.n),
          controlado=controlado or qty_on_hand>0,
          updated_at=now()
    where catalogo_id=ref.id and qty_on_hand>0;
  end loop;
  perform set_config('app.consumindo_reserva','',true);
  return new;
 end if;

 -- Só valida quando o lote passa a reservar: inserção, troca dos itens ou
 -- volta de estado inativo para ativo. Atualização de lance/estado durante
 -- o leilão não revalida (a reserva já é deste lote).
 if not v_ativo then return new; end if;
 if tg_op='UPDATE' and old.catalogo_ids is not distinct from new.catalogo_ids
    and old.execution_status in ('scheduled','opening','open','closing','review','interrupted')
 then return new; end if;

 for ref in select x as id, count(*)::integer as n
            from unnest(new.catalogo_ids) x group by x order by x loop
  select e.qty_on_hand,e.controlado,c.codigo,c.nome
    into v_qty,v_controlado,v_codigo,v_nome
  from public.catalogo_figurinhas c
  left join public.catalogo_estoque e on e.catalogo_id=c.id
  where c.id=ref.id;
  if not found or not coalesce(v_controlado,false) then
   continue; -- sem saldo lançado: monta livre, sem reserva
  end if;
  v_outros:=public.catalogo_reservado(ref.id,new.id);
  if v_outros+ref.n>coalesce(v_qty,0) then
   raise exception 'Estoque insuficiente para reservar % — %: saldo de % un., % já reservada(s) em outro lote/programação. Lance saldo no Estoque ou remova o item deste lote.',
     v_codigo,v_nome,coalesce(v_qty,0),v_outros;
  end if;
 end loop;
 return new;
end $$;

drop trigger if exists auction_program_lots_reserva_estoque on public.auction_program_lots;
create trigger auction_program_lots_reserva_estoque
 before insert or update of catalogo_ids,execution_status,leader_cents
 on public.auction_program_lots
 for each row execute function public.auction_program_lot_reserva_estoque();

-- Ajuste manual: lançar saldo torna o item controlado; reduzir item já
-- controlado abaixo do reservado é recusado (a baixa da venda é exceção,
-- sinalizada pela trigger do lote).
create or replace function public.catalogo_estoque_reserva_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_reservado integer;
begin
 if new.qty_on_hand>0 then new.controlado:=true; end if;
 if tg_op='UPDATE' and old.controlado and new.qty_on_hand<old.qty_on_hand
    and coalesce(current_setting('app.consumindo_reserva',true),'')<>'1' then
  v_reservado:=public.catalogo_reservado(new.catalogo_id);
  if new.qty_on_hand<v_reservado then
   raise exception 'Saldo não pode ficar abaixo do reservado: % un. reservada(s) em programação. Remova o lote ou cancele a programação antes de reduzir.',
     v_reservado;
  end if;
 end if;
 return new;
end $$;

drop trigger if exists catalogo_estoque_reserva_guard on public.catalogo_estoque;
create trigger catalogo_estoque_reserva_guard
 before insert or update of qty_on_hand on public.catalogo_estoque
 for each row execute function public.catalogo_estoque_reserva_guard();

-- save_auction_program passa a aceitar catalogoCodigos [{formato,codigo}]
-- (seletor Prizm/Gold Crumple e "Montar lote" do Estoque, que conhecem o
-- código, não o uuid) e resolve para catalogo_ids no mesmo salvamento,
-- onde a trigger acima reserva/bloqueia. Restante idêntico à versão de
-- 20261226220000.
CREATE OR REPLACE FUNCTION public.save_auction_program(p_id uuid, p_revision integer, p_header jsonb, p_lots jsonb, p_publish boolean, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
 if jsonb_typeof(p_lots)<>'array' or jsonb_array_length(p_lots)>200 then raise exception 'Informe até 200 lotes.';end if;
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
  -- Foto vinculada à programação OU foto do catálogo (Variedades/Prizm/Gold):
  -- o catálogo é a fonte, sem upload manual lote a lote.
  if exists(select 1 from unnest(v_images) x where not exists(select 1 from public.auction_program_images i
    where i.program_id=p_id and i.path=x and i.cleaned_at is null)
    and not exists(select 1 from public.catalogo_figurinhas c
      where c.ativo and c.imagem_url like '%/lot-images/'||x)) then raise exception 'Foto não vinculada a esta programação.';end if;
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
  insert into public.auction_program_lots(id,program_id,position,title,description,image_path,image_paths,start_cents,increment_cents,buy_now_cents,option_cents,engine_lot_id,catalogo_ids)
   values((item->>'id')::uuid,p_id,pos,item->>'title',coalesce(item->>'description',''),v_images[1],v_images,
    v_start,v_increment,v_buy_now,v_options,
    coalesce(item->>'engineLotId',p_id::text||'-'||pos),
    coalesce((select array_agg(distinct cid) from (
      select x::uuid cid from jsonb_array_elements_text(coalesce(item->'catalogoIds','[]'::jsonb)) x
       where exists(select 1 from public.catalogo_figurinhas c where c.id=x::uuid)
      union
      select c.id from jsonb_array_elements(coalesce(item->'catalogoCodigos','[]'::jsonb)) r
       join public.catalogo_figurinhas c on c.formato=r->>'formato' and c.codigo=upper(r->>'codigo') and c.ativo
     ) refs),'{}'::uuid[]));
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
end $function$
;

commit;
