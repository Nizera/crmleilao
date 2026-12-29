-- Estoque com etiqueta por unidade e quarentena de 48h (desenho aprovado
-- pelo Daniel em 2026-12-29, quarentena de 48 horas).
--
-- Regra nova, sobre a reserva da 20261227130000:
-- * A baixa definitiva sai do arremate e vai para o PAGAMENTO. No arremate
--   nasce uma etiqueta "comprometida" com o nome do cliente; o saldo
--   (qty_on_hand) continua contando a unidade física até ela ser paga.
-- * Disponível = saldo - reservado na programação - comprometido
--   aguardando pagamento - quarentena ativa. A programação só enxerga o
--   disponível: a mesma unidade nunca entra em dois lotes.
-- * Lote cancelado/expirado sem pagar: a etiqueta entra em QUARENTENA por
--   48h com o nome do cliente. Não volta para disponível na hora.
-- * Cliente paga/recupera dentro da quarentena: recuperação automática e
--   segura, a cadeira ainda tinha a etiqueta dele.
-- * Quarentena venceu: a unidade volta para disponível e pode ser
--   reprogramada. Pagamento tardio depois disso só recupera se a unidade
--   estiver livre, conferindo e travando atomicamente; se já foi
--   reprogramada/arrematada por outro, a programação nova tem prioridade
--   e a recuperação é recusada com mensagem clara (devolução/crédito é
--   decisão do SAC, com alerta registrado).
-- * Estorno depois de pago: caixa não saiu -> quarentena (saldo volta,
--   bloqueado); já postada -> não volta ao estoque até devolução física
--   conferida (alerta; ajuste manual registrado quando chegar).
-- * Toda mudança de etiqueta grava linha imutável em
--   catalogo_movimentacoes (quem, quando, lote, cliente).
-- * Item sem saldo lançado (controlado=false, ex.: Variedades) continua
--   montando livre, sem etiqueta, como hoje.
-- Transição: lotes arrematados aguardando pagamento (ou cancelados há
-- menos de 48h) cuja baixa já tinha acontecido no arremate ganham
-- etiqueta retroativa e o saldo volta +1 por unidade, de modo que o
-- DISPONÍVEL antes e depois é exatamente o mesmo (equivalência provada
-- no teste scripts/estoque-quarentena.test.mjs).
begin;

-- ---------------------------------------------------------------------------
-- Etiqueta por unidade comprometida (do arremate em diante). A reserva da
-- programação continua derivada dos lotes ativos (catalogo_reservado).
-- ---------------------------------------------------------------------------
create table if not exists public.catalogo_etiquetas (
  id uuid primary key default gen_random_uuid(),
  catalogo_id uuid not null references public.catalogo_figurinhas(id) on delete restrict,
  slot integer not null default 1 check (slot >= 1),
  estado text not null check (estado in ('comprometida','quarentena','paga','liberada')),
  program_lot_id uuid references public.auction_program_lots(id) on delete set null,
  crm_lot_id uuid references public.lots(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  quarentena_ate timestamptz,
  motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (program_lot_id, catalogo_id, slot)
);
create index if not exists catalogo_etiquetas_item_estado_idx
  on public.catalogo_etiquetas (catalogo_id, estado);
create index if not exists catalogo_etiquetas_crm_lot_idx
  on public.catalogo_etiquetas (crm_lot_id) where crm_lot_id is not null;
create index if not exists catalogo_etiquetas_quarentena_idx
  on public.catalogo_etiquetas (quarentena_ate) where estado = 'quarentena';

-- Histórico imutável de movimentações do catálogo.
create table if not exists public.catalogo_movimentacoes (
  id bigint generated always as identity primary key,
  catalogo_id uuid not null references public.catalogo_figurinhas(id) on delete restrict,
  etiqueta_id uuid references public.catalogo_etiquetas(id) on delete set null,
  tipo text not null,
  de_estado text,
  para_estado text,
  program_lot_id uuid,
  crm_lot_id uuid,
  customer_id uuid,
  actor text,
  detalhe jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists catalogo_movimentacoes_item_idx
  on public.catalogo_movimentacoes (catalogo_id, created_at desc);
create index if not exists catalogo_movimentacoes_recentes_idx
  on public.catalogo_movimentacoes (created_at desc);

create or replace function public.catalogo_movimentacoes_imutavel()
returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Histórico de movimentações do estoque não pode ser alterado nem apagado.'; end $$;
drop trigger if exists catalogo_movimentacoes_imutavel on public.catalogo_movimentacoes;
create trigger catalogo_movimentacoes_imutavel
 before update or delete on public.catalogo_movimentacoes
 for each row execute function public.catalogo_movimentacoes_imutavel();

-- Alertas para o SAC (quarentena vencendo é derivada na leitura; pagamento
-- tardio sem unidade e estorno postado são gravados aqui).
create table if not exists public.catalogo_alertas (
  id bigint generated always as identity primary key,
  tipo text not null,
  catalogo_id uuid references public.catalogo_figurinhas(id) on delete set null,
  crm_lot_id uuid references public.lots(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  detalhe text not null,
  created_at timestamptz not null default now(),
  resolvido_at timestamptz
);
create index if not exists catalogo_alertas_abertos_idx
  on public.catalogo_alertas (created_at desc) where resolvido_at is null;

alter table public.catalogo_etiquetas enable row level security;
alter table public.catalogo_movimentacoes enable row level security;
alter table public.catalogo_alertas enable row level security;
revoke all on public.catalogo_etiquetas, public.catalogo_movimentacoes,
  public.catalogo_alertas from public, anon, authenticated;
grant all on public.catalogo_etiquetas, public.catalogo_movimentacoes,
  public.catalogo_alertas to service_role;
grant select on public.catalogo_etiquetas, public.catalogo_movimentacoes,
  public.catalogo_alertas to authenticated;
grant usage, select on sequence public.catalogo_movimentacoes_id_seq,
  public.catalogo_alertas_id_seq to service_role;
drop policy if exists catalogo_etiquetas_admin_read on public.catalogo_etiquetas;
create policy catalogo_etiquetas_admin_read on public.catalogo_etiquetas
  for select to authenticated using (public.is_admin());
drop policy if exists catalogo_movimentacoes_admin_read on public.catalogo_movimentacoes;
create policy catalogo_movimentacoes_admin_read on public.catalogo_movimentacoes
  for select to authenticated using (public.is_admin());
drop policy if exists catalogo_alertas_admin_read on public.catalogo_alertas;
create policy catalogo_alertas_admin_read on public.catalogo_alertas
  for select to authenticated using (public.is_admin());

-- Histórico/etiquetas/alertas: TRUNCATE nunca pela API (nem authenticated),
-- e o histórico é imutável também contra truncate de service_role.
revoke truncate on public.catalogo_etiquetas, public.catalogo_movimentacoes,
  public.catalogo_alertas, public.catalogo_estoque
  from public, anon, authenticated;
create or replace function public.catalogo_truncate_bloqueado()
returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Tabelas do estoque (etiquetas, histórico e alertas) não podem ser truncadas.'; end $$;
drop trigger if exists catalogo_movimentacoes_sem_truncate on public.catalogo_movimentacoes;
create trigger catalogo_movimentacoes_sem_truncate
 before truncate on public.catalogo_movimentacoes
 for each statement execute function public.catalogo_truncate_bloqueado();
drop trigger if exists catalogo_etiquetas_sem_truncate on public.catalogo_etiquetas;
create trigger catalogo_etiquetas_sem_truncate
 before truncate on public.catalogo_etiquetas
 for each statement execute function public.catalogo_truncate_bloqueado();
drop trigger if exists catalogo_alertas_sem_truncate on public.catalogo_alertas;
create trigger catalogo_alertas_sem_truncate
 before truncate on public.catalogo_alertas
 for each statement execute function public.catalogo_truncate_bloqueado();

-- Saldo só muda por RPC/trigger (ajuste manual auditado, baixa, estorno):
-- escrita direta na tabela pela API fica revogada.
revoke insert, update, delete on public.catalogo_estoque
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Identidade do chamador. current_user dentro de SECURITY DEFINER é o dono
-- da função, não quem chamou: a permissão se decide por auth.uid() (claim
-- do JWT). auth.uid() nulo = service_role/worker (sem JWT de usuário).
-- ---------------------------------------------------------------------------
create or replace function public.catalogo_auth_uid()
returns uuid language plpgsql stable security definer set search_path='' as $$
begin
 return auth.uid();
exception when invalid_schema_name or undefined_function then
 return null; -- ambiente de teste sem schema auth: trata como service
end $$;
revoke all on function public.catalogo_auth_uid() from public, anon, authenticated;

-- Autor gravado no histórico: com usuário logado, deriva de admin_profiles
-- pelo auth.uid() (p_actor/GUC app.actor são forjáveis e são ignorados);
-- só sem auth (service/worker) o fallback informado é aceito.
create or replace function public.catalogo_actor(p_fallback text default null)
returns text language plpgsql stable security definer set search_path='' as $$
declare v_uid uuid := public.catalogo_auth_uid(); v_nome text;
begin
 if v_uid is not null then
  begin
   select coalesce(nullif(name,''), id::text) into v_nome
   from public.admin_profiles where id=v_uid;
  exception when undefined_table then v_nome := null;
  end;
  return coalesce(v_nome, v_uid::text);
 end if;
 return coalesce(nullif(p_fallback,''),
   nullif(current_setting('app.actor', true),''), session_user);
end $$;
revoke all on function public.catalogo_actor(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Contagens. Quarentena vencida não ocupa (leitura pelo relógio, sem
-- depender de varredura); a varredura só formaliza estado e histórico.
-- ---------------------------------------------------------------------------
create or replace function public.catalogo_etiquetas_ocupadas(p_catalogo_id uuid)
returns table(comprometido integer, quarentena integer)
language sql stable security definer set search_path='' as $$
 select count(*) filter (where estado='comprometida')::integer,
        count(*) filter (where estado='quarentena' and quarentena_ate > now())::integer
 from public.catalogo_etiquetas where catalogo_id = p_catalogo_id
$$;

create or replace function public.catalogo_ocupado(p_catalogo_id uuid, p_excluir_lote uuid default null)
returns integer language sql stable security definer set search_path='' as $$
 select public.catalogo_reservado(p_catalogo_id, p_excluir_lote)
      + (select comprometido + quarentena from public.catalogo_etiquetas_ocupadas(p_catalogo_id))
$$;

-- Resumo para a tela de Estoque, agora separando cada estado.
drop function if exists public.catalogo_reservas(uuid[]);
create function public.catalogo_reservas(p_ids uuid[])
returns table(catalogo_id uuid, qty_on_hand integer, qty_reservado integer,
              qty_comprometido integer, qty_quarentena integer,
              qty_disponivel integer, controlado boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 if public.catalogo_auth_uid() is not null then
  if not public.is_admin() then
   raise exception 'Sem acesso ao estoque.' using errcode='42501';
  end if;
 end if;
 return query
  select c.id, coalesce(e.qty_on_hand,0), public.catalogo_reservado(c.id),
         oc.comprometido, oc.quarentena,
         coalesce(e.qty_on_hand,0) - public.catalogo_reservado(c.id)
           - oc.comprometido - oc.quarentena,
         coalesce(e.controlado,false)
  from public.catalogo_figurinhas c
  left join public.catalogo_estoque e on e.catalogo_id=c.id
  cross join lateral public.catalogo_etiquetas_ocupadas(c.id) oc
  where c.id=any(coalesce(p_ids,'{}'::uuid[]));
end $$;
revoke all on function public.catalogo_reservas(uuid[]),
  public.catalogo_etiquetas_ocupadas(uuid), public.catalogo_ocupado(uuid,uuid)
  from public, anon;
grant execute on function public.catalogo_reservas(uuid[]) to authenticated, service_role;

create or replace function public.catalogo_registrar_movimento(
  p_etiqueta public.catalogo_etiquetas, p_tipo text, p_de text, p_detalhe jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
 insert into public.catalogo_movimentacoes(catalogo_id, etiqueta_id, tipo, de_estado,
   para_estado, program_lot_id, crm_lot_id, customer_id, actor, detalhe)
 values (p_etiqueta.catalogo_id, p_etiqueta.id, p_tipo, p_de, p_etiqueta.estado,
   p_etiqueta.program_lot_id, p_etiqueta.crm_lot_id, p_etiqueta.customer_id,
   -- Com auth presente o autor é o admin_profiles do auth.uid(); o GUC
   -- app.actor (forjável via set_config) só vale sem auth (worker).
   public.catalogo_actor(null), coalesce(p_detalhe,'{}'::jsonb));
end $$;
revoke all on function public.catalogo_registrar_movimento(public.catalogo_etiquetas,text,text,jsonb)
  from public, anon, authenticated;

-- Varredura: formaliza quarentenas vencidas (estado + histórico + alerta de
-- vencimento próximo é derivado na leitura da tela). Idempotente.
create or replace function public.catalogo_expirar_quarentenas()
returns integer language plpgsql security definer set search_path='' as $$
declare e public.catalogo_etiquetas%rowtype; n integer := 0;
begin
 for e in select * from public.catalogo_etiquetas
          where estado='quarentena' and quarentena_ate <= now()
          order by quarentena_ate for update skip locked loop
  update public.catalogo_etiquetas set estado='liberada', updated_at=now(),
    motivo='quarentena de 48h vencida sem pagamento' where id=e.id returning * into e;
  perform public.catalogo_registrar_movimento(e,'fim_quarentena','quarentena',
    jsonb_build_object('quarentena_ate', e.quarentena_ate));
  n := n + 1;
 end loop;
 return n;
end $$;
revoke all on function public.catalogo_expirar_quarentenas() from public, anon, authenticated;
grant execute on function public.catalogo_expirar_quarentenas() to service_role;

-- Alertas abertos + quarentenas vencendo em 24h, para a tela de Estoque.
create or replace function public.catalogo_alertas_estoque()
returns table(tipo text, catalogo_id uuid, codigo text, nome text,
              crm_lot_id uuid, customer_id uuid, cliente text,
              detalhe text, vence_em timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if public.catalogo_auth_uid() is not null then
  if not public.is_admin() then
   raise exception 'Sem acesso ao estoque.' using errcode='42501';
  end if;
 end if;
 return query
  select a.tipo, a.catalogo_id, c.codigo, c.nome, a.crm_lot_id, a.customer_id,
         cu.name, a.detalhe, null::timestamptz, a.created_at
  from public.catalogo_alertas a
  left join public.catalogo_figurinhas c on c.id=a.catalogo_id
  left join public.customers cu on cu.id=a.customer_id
  where a.resolvido_at is null
  union all
  select 'quarentena_vencendo', e.catalogo_id, c.codigo, c.nome, e.crm_lot_id,
         e.customer_id, cu.name,
         'Quarentena de 48h vencendo: se o cliente pagar até o prazo, recupera a unidade; depois ela volta para disponível.',
         e.quarentena_ate, e.updated_at
  from public.catalogo_etiquetas e
  join public.catalogo_figurinhas c on c.id=e.catalogo_id
  left join public.customers cu on cu.id=e.customer_id
  where e.estado='quarentena' and e.quarentena_ate > now()
    and e.quarentena_ate <= now() + interval '24 hours'
  union all
  -- Etiqueta comprometida órfã: arremate sem lote do cliente amarrado há
  -- mais de 1h (vínculo tardio falhou): unidade ocupada sem dono visível.
  select 'etiqueta_orfa', e.catalogo_id, c.codigo, c.nome, e.crm_lot_id,
         e.customer_id, cu.name,
         'Etiqueta comprometida sem lote do cliente amarrado há mais de 1h: conferir o vínculo do arremate antes de prometer ou reprogramar a unidade.',
         null::timestamptz, e.created_at
  from public.catalogo_etiquetas e
  join public.catalogo_figurinhas c on c.id=e.catalogo_id
  left join public.customers cu on cu.id=e.customer_id
  where e.estado='comprometida' and e.crm_lot_id is null
    and e.created_at < now() - interval '1 hour'
  order by created_at desc;
end $$;
revoke all on function public.catalogo_alertas_estoque() from public, anon;
grant execute on function public.catalogo_alertas_estoque() to authenticated, service_role;

create or replace function public.catalogo_registrar_alerta(
  p_tipo text, p_catalogo_id uuid, p_crm_lot_id uuid, p_customer_id uuid, p_detalhe text)
returns bigint language plpgsql security definer set search_path='' as $$
declare v_id bigint;
begin
 if public.catalogo_auth_uid() is not null then
  if not public.has_staff_write() then
   raise exception 'Sem acesso ao estoque.' using errcode='42501';
  end if;
 end if;
 -- Um alerta aberto por tipo+lote: repetir a tentativa não duplica.
 select id into v_id from public.catalogo_alertas
  where tipo=p_tipo and crm_lot_id is not distinct from p_crm_lot_id
    and catalogo_id is not distinct from p_catalogo_id and resolvido_at is null
  limit 1;
 if v_id is not null then return v_id; end if;
 insert into public.catalogo_alertas(tipo, catalogo_id, crm_lot_id, customer_id, detalhe)
 values (p_tipo, p_catalogo_id, p_crm_lot_id, p_customer_id, p_detalhe) returning id into v_id;
 return v_id;
end $$;
revoke all on function public.catalogo_registrar_alerta(text,uuid,uuid,uuid,text) from public, anon;
grant execute on function public.catalogo_registrar_alerta(text,uuid,uuid,uuid,text)
  to authenticated, service_role;

-- Resolver alerta da tela de Estoque (escrita: owner/staff). A expiração de
-- quarentena já existe acima (catalogo_expirar_quarentenas, service_role).
create or replace function public.catalogo_resolver_alerta(p_id bigint)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if public.catalogo_auth_uid() is not null then
  if not public.has_staff_write() then
   raise exception 'Sem acesso ao estoque.' using errcode='42501';
  end if;
 end if;
 update public.catalogo_alertas set resolvido_at=now()
  where id=p_id and resolvido_at is null;
 return found;
end $$;
revoke all on function public.catalogo_resolver_alerta(bigint) from public, anon;
grant execute on function public.catalogo_resolver_alerta(bigint)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Lote da programação: valida contra o OCUPADO (reserva + comprometido +
-- quarentena) e, no arremate, cria a etiqueta comprometida SEM baixar.
-- ---------------------------------------------------------------------------
create or replace function public.auction_program_lot_reserva_estoque()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 ref record; v_status text; v_qty integer; v_controlado boolean;
 v_ocupado integer; v_codigo text; v_nome text; v_customer uuid;
 e public.catalogo_etiquetas%rowtype; i integer;
 v_ativo boolean := new.execution_status in
   ('scheduled','opening','open','closing','review','interrupted');
 -- Só a TRANSIÇÃO para encerrado com líder cria/reativa etiqueta:
 -- re-sync de lote já encerrado (closed->closed, mesmo líder) não pode
 -- ressuscitar etiqueta liberada/paga nem duplicar comprometida.
 v_arrematou boolean := new.execution_status='closed' and new.leader_cents is not null
   and (tg_op='INSERT' or old.execution_status<>'closed' or old.leader_cents is null);
 v_crm_status text;
begin
 if coalesce(cardinality(new.catalogo_ids),0)=0 then return new; end if;
 select status into v_status from public.auction_programs where id=new.program_id;
 if v_status in ('cancelled','completed') and not v_arrematou then return new; end if;

 insert into public.catalogo_estoque(catalogo_id)
  select distinct x from unnest(new.catalogo_ids) x
  where exists(select 1 from public.catalogo_figurinhas c where c.id=x)
  on conflict (catalogo_id) do nothing;
 perform 1 from public.catalogo_estoque
  where catalogo_id=any(new.catalogo_ids) order by catalogo_id for update;

 if v_arrematou then
  -- Lote do cliente já cancelado/pago/postado/entregue: o desfecho já
  -- aconteceu (quarentena/baixa pela trigger de lots, ou vínculo tardio
  -- reconcilia); não criar nem reativar etiqueta comprometida aqui.
  select customer_id, status::text into v_customer, v_crm_status
    from public.lots where id=new.crm_lot_id;
  if v_crm_status in ('cancelled','paid','shipped','delivered') then
   return new;
  end if;
  -- Etiqueta comprometida por unidade de item controlado.
  for ref in select x as id, count(*)::integer as n
             from unnest(new.catalogo_ids) x group by x loop
   select controlado into v_controlado from public.catalogo_estoque where catalogo_id=ref.id;
   if not coalesce(v_controlado,false) then continue; end if;
   for i in 1..ref.n loop
    insert into public.catalogo_etiquetas(catalogo_id, slot, estado, program_lot_id,
      crm_lot_id, customer_id, motivo)
    values (ref.id, i, 'comprometida', new.id, new.crm_lot_id, v_customer,
      'arremate: aguardando pagamento')
    on conflict (program_lot_id, catalogo_id, slot) do update
      set estado='comprometida', crm_lot_id=excluded.crm_lot_id,
          customer_id=excluded.customer_id, quarentena_ate=null, updated_at=now()
      where public.catalogo_etiquetas.estado='liberada'
    returning * into e;
    if e.id is not null then
     perform public.catalogo_registrar_movimento(e,'comprometida_arremate',null,
       jsonb_build_object('leader_cents', new.leader_cents));
    end if;
   end loop;
  end loop;
  return new;
 end if;

 -- Encerrado SEM arrematante (só na transição): libera etiqueta que
 -- porventura exista e a reserva derivada já deixou de contar. Sem
 -- quarentena: ninguém tinha direito. Re-sync closed->closed não mexe.
 if new.execution_status='closed' and new.leader_cents is null
    and (tg_op='INSERT' or old.execution_status<>'closed'
         or old.leader_cents is not null) then
  for e in select * from public.catalogo_etiquetas
           where program_lot_id=new.id and estado='comprometida' for update loop
   update public.catalogo_etiquetas set estado='liberada', updated_at=now(),
     motivo='encerrado sem arrematante' where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'liberada_sem_arremate','comprometida');
  end loop;
  return new;
 end if;

 if not v_ativo then return new; end if;
 if tg_op='UPDATE' and old.catalogo_ids is not distinct from new.catalogo_ids
    and old.execution_status in ('scheduled','opening','open','closing','review','interrupted')
 then return new; end if;

 for ref in select x as id, count(*)::integer as n
            from unnest(new.catalogo_ids) x group by x order by x loop
  select e2.qty_on_hand,e2.controlado,c.codigo,c.nome
    into v_qty,v_controlado,v_codigo,v_nome
  from public.catalogo_figurinhas c
  left join public.catalogo_estoque e2 on e2.catalogo_id=c.id
  where c.id=ref.id;
  if not found or not coalesce(v_controlado,false) then
   continue; -- sem saldo lançado: monta livre, sem reserva
  end if;
  v_ocupado:=public.catalogo_ocupado(ref.id,new.id);
  if v_ocupado+ref.n>coalesce(v_qty,0) then
   raise exception 'Estoque insuficiente para reservar % — %: saldo de % un., % já ocupada(s) (programação, aguardando pagamento ou quarentena de 48h). Lance saldo no Estoque ou remova o item deste lote.',
     v_codigo,v_nome,coalesce(v_qty,0),v_ocupado;
  end if;
 end loop;
 return new;
end $$;

-- Sincronização tardia do lote do cliente: amarrar/trocar crm_lot_id move
-- as etiquetas do lote da programação e RECONCILIA com o status atual do
-- lote do cliente (o desfecho pode ter acontecido antes do vínculo):
-- pago/postado/entregue baixa, cancelado entra em quarentena contada do
-- cancelamento (payment_expired_at/updated_at + 48h), aguardando fica
-- comprometida. Cliente é sobrescrito pelo do lote novo.
create or replace function public.auction_program_lot_etiqueta_vinculo()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 e public.catalogo_etiquetas%rowtype; v_de text; v_qty integer; v_n integer := 0;
 v_lot public.lots%rowtype;
begin
 if new.crm_lot_id is not distinct from old.crm_lot_id then return new; end if;
 if new.crm_lot_id is null then
  -- Desvinculou: etiqueta comprometida/quarentena fica órfã (alerta
  -- derivado em catalogo_alertas_estoque após 1h), sem dono antigo.
  for e in select * from public.catalogo_etiquetas
           where program_lot_id=new.id
             and estado in ('comprometida','quarentena')
           order by catalogo_id, slot for update loop
   v_de := e.estado;
   update public.catalogo_etiquetas
      set crm_lot_id=null, customer_id=null, updated_at=now(),
          motivo='vínculo com lote do cliente removido'
    where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'desvinculada',v_de,
     jsonb_build_object('crm_lot_id_anterior', old.crm_lot_id));
  end loop;
  return new;
 end if;
 select * into v_lot from public.lots where id=new.crm_lot_id;
 if not found then return new; end if;
 perform 1 from public.catalogo_estoque s
  where s.catalogo_id in (select catalogo_id from public.catalogo_etiquetas
                          where program_lot_id=new.id)
  order by s.catalogo_id for update;
 for e in select * from public.catalogo_etiquetas
          where program_lot_id=new.id
            and estado in ('comprometida','quarentena','liberada')
          order by catalogo_id, slot for update loop
  v_de := e.estado; v_n := v_n + 1;
  if v_lot.status::text in ('paid','shipped','delivered') then
   -- Baixa definitiva, sem greatest silencioso: saldo zero é
   -- inconsistência e recusa o vínculo inteiro com mensagem clara.
   perform set_config('app.consumindo_reserva','1',true);
   update public.catalogo_estoque
      set qty_on_hand=qty_on_hand-1, updated_at=now()
    where catalogo_id=e.catalogo_id and qty_on_hand>0
    returning qty_on_hand into v_qty;
   perform set_config('app.consumindo_reserva','',true);
   if not found then
    raise exception 'Vínculo tardio recusado: lote já pago, mas o saldo do item está zerado e não dá para baixar a unidade. Confira o saldo no Estoque (ajuste manual) antes de amarrar este lote.'
      using detail=jsonb_build_object('crm_lot_id', new.crm_lot_id,
        'catalogo_id', e.catalogo_id, 'program_lot_id', new.id)::text;
   end if;
   update public.catalogo_etiquetas
      set estado='paga', crm_lot_id=new.crm_lot_id,
          customer_id=v_lot.customer_id, quarentena_ate=null,
          updated_at=now(), motivo='vínculo tardio: lote já pago, baixa definitiva'
    where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'baixa_vinculo_tardio',v_de,
     jsonb_build_object('crm_lot_id_anterior', old.crm_lot_id,
       'lot_status', v_lot.status::text));
  elsif v_lot.status::text='cancelled' then
   update public.catalogo_etiquetas
      set estado='quarentena', crm_lot_id=new.crm_lot_id,
          customer_id=v_lot.customer_id,
          quarentena_ate=coalesce(v_lot.payment_expired_at, v_lot.updated_at)
            + interval '48 hours',
          updated_at=now(),
          motivo='vínculo tardio: lote já cancelado, quarentena de 48h do cancelamento'
    where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'quarentena_vinculo_tardio',v_de,
     jsonb_build_object('crm_lot_id_anterior', old.crm_lot_id,
       'quarentena_ate', e.quarentena_ate));
  else
   update public.catalogo_etiquetas
      set estado='comprometida', crm_lot_id=new.crm_lot_id,
          customer_id=v_lot.customer_id, quarentena_ate=null,
          updated_at=now(), motivo='vínculo tardio: aguardando pagamento'
    where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'vinculada',v_de,
     jsonb_build_object('crm_lot_id_anterior', old.crm_lot_id));
  end if;
 end loop;
 -- Encerrado com arrematante, item controlado e nenhuma etiqueta para
 -- mover (ex.: etiqueta já paga em outro lote): SAC precisa saber.
 if v_n=0 and new.execution_status='closed' and new.leader_cents is not null
    and exists (select 1 from unnest(coalesce(new.catalogo_ids,'{}'::uuid[])) x
                join public.catalogo_estoque s on s.catalogo_id=x and s.controlado)
 then
  perform public.catalogo_registrar_alerta('vinculo_sem_etiqueta', null,
    new.crm_lot_id, v_lot.customer_id,
    'Vínculo tardio sem etiqueta para mover: lote da programação encerrado com arrematante e item controlado, mas nenhuma etiqueta comprometida/quarentena/liberada existia. Conferir saldo e baixa manualmente.');
 end if;
 return new;
end $$;
drop trigger if exists auction_program_lots_etiqueta_vinculo on public.auction_program_lots;
create trigger auction_program_lots_etiqueta_vinculo
 after update of crm_lot_id on public.auction_program_lots
 for each row execute function public.auction_program_lot_etiqueta_vinculo();

-- ---------------------------------------------------------------------------
-- Lote do cliente: pagamento baixa, cancelamento quarentena, recuperação
-- confere e trava atomicamente. Vale para Pix, voucher integral (status
-- paid), manual e recuperação em lote: todos passam pelo status.
-- ---------------------------------------------------------------------------
create or replace function public.lots_etiqueta_estoque()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 e public.catalogo_etiquetas%rowtype; ref record;
 v_qty integer; v_ocupado integer; v_codigo text; v_nome text;
begin
 if old.status is not distinct from new.status then return new; end if;
 -- Trava o estoque dos itens envolvidos, ordem fixa (anti-corrida).
 perform 1 from public.catalogo_estoque s
  where s.catalogo_id in (select catalogo_id from public.catalogo_etiquetas
                          where crm_lot_id=new.id)
  order by s.catalogo_id for update;

 -- Pagamento confirmado (inclusive voucher integral e shipped/delivered
 -- direto): baixa definitiva uma única vez por etiqueta.
 if new.status in ('paid','shipped','delivered')
    and old.status in ('pending_payment','cancelled') then
  if old.status='cancelled' then
   -- Pagou depois do cancelamento: primeiro garante a unidade (quarentena
   -- dele ou livre), senão recusa inteiro, sem baixar nada.
   perform public.catalogo_garantir_unidades(new.id);
  end if;
  for e in select * from public.catalogo_etiquetas
           where crm_lot_id=new.id and estado in ('comprometida','quarentena')
           order by catalogo_id, slot for update loop
   update public.catalogo_etiquetas set estado='paga', quarentena_ate=null,
     updated_at=now(), motivo='pagamento confirmado: baixa definitiva'
     where id=e.id returning * into e;
   perform set_config('app.consumindo_reserva','1',true);
   update public.catalogo_estoque
      set qty_on_hand=qty_on_hand-1, updated_at=now()
    where catalogo_id=e.catalogo_id and qty_on_hand>0;
   perform set_config('app.consumindo_reserva','',true);
   if not found then
    -- Saldo zerado com etiqueta viva é inconsistência: recusar a
    -- transação inteira (pagamento não confirma) em vez de baixar
    -- silenciosamente com greatest(0,...). Alerta gravado aqui seria
    -- desfeito pelo rollback; o detail JSON carrega os ids p/ o SAC/log.
    raise exception 'Pagamento não confirmado: o saldo do item está zerado e não dá para baixar a unidade deste lote. Confira o saldo no Estoque (ajuste manual com motivo) e confirme o pagamento novamente; não prometa o item ao cliente antes disso.'
      using detail=jsonb_build_object('crm_lot_id', new.id,
        'catalogo_id', e.catalogo_id, 'etiqueta_id', e.id)::text;
   end if;
   perform public.catalogo_registrar_movimento(e,'baixa_pagamento',
     case when old.status='cancelled' then 'quarentena' else 'comprometida' end);
  end loop;
  return new;
 end if;

 -- Recuperação (cancelado -> aguardando): quarentena dele volta a
 -- comprometida; quarentena vencida só recupera com unidade livre.
 if old.status='cancelled' and new.status='pending_payment' then
  perform public.catalogo_garantir_unidades(new.id);
  for e in select * from public.catalogo_etiquetas
           where crm_lot_id=new.id and estado='quarentena'
           order by catalogo_id, slot for update loop
   update public.catalogo_etiquetas set estado='comprometida', quarentena_ate=null,
     updated_at=now(), motivo='lote recuperado: aguardando pagamento'
     where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'recuperada','quarentena');
  end loop;
  return new;
 end if;

 -- Cancelamento/expiração sem pagar: quarentena de 48h com nome dele.
 if old.status='pending_payment' and new.status='cancelled' then
  for e in select * from public.catalogo_etiquetas
           where crm_lot_id=new.id and estado='comprometida'
           order by catalogo_id, slot for update loop
   update public.catalogo_etiquetas set estado='quarentena',
     quarentena_ate=now()+interval '48 hours', updated_at=now(),
     motivo='lote cancelado/expirado sem pagamento: quarentena de 48h'
     where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'inicio_quarentena','comprometida',
     jsonb_build_object('quarentena_ate', e.quarentena_ate));
  end loop;
  return new;
 end if;

 -- Estorno depois de pago.
 if old.status in ('paid','shipped','delivered') and new.status='cancelled' then
  for e in select * from public.catalogo_etiquetas
           where crm_lot_id=new.id and estado='paga'
           order by catalogo_id, slot for update loop
   if old.shipped_at is null and old.status='paid' then
    -- Caixa não saiu: unidade volta ao saldo, mas em quarentena.
    update public.catalogo_estoque set qty_on_hand=qty_on_hand+1, updated_at=now()
     where catalogo_id=e.catalogo_id;
    update public.catalogo_etiquetas set estado='quarentena',
      quarentena_ate=now()+interval '48 hours', updated_at=now(),
      motivo='estorno antes da postagem: quarentena de 48h'
      where id=e.id returning * into e;
    perform public.catalogo_registrar_movimento(e,'estorno_quarentena','paga',
      jsonb_build_object('quarentena_ate', e.quarentena_ate));
   else
    -- Já postada: não volta ao estoque até devolução física conferida.
    perform public.catalogo_registrar_movimento(e,'estorno_postado','paga');
    perform public.catalogo_registrar_alerta('estorno_postado', e.catalogo_id,
      new.id, new.customer_id,
      'Estorno de lote já postado: a unidade NÃO voltou ao estoque. Só lançar saldo quando a devolução física chegar e for conferida.');
   end if;
  end loop;
  return new;
 end if;

 -- Reversão pago -> aguardando (correção administrativa): unidade volta a
 -- comprometida e o saldo volta, sem duplicar.
 if old.status in ('paid','shipped','delivered') and new.status='pending_payment' then
  for e in select * from public.catalogo_etiquetas
           where crm_lot_id=new.id and estado='paga'
           order by catalogo_id, slot for update loop
   update public.catalogo_estoque set qty_on_hand=qty_on_hand+1, updated_at=now()
    where catalogo_id=e.catalogo_id;
   update public.catalogo_etiquetas set estado='comprometida', updated_at=now(),
     motivo='pagamento revertido: aguardando novamente'
     where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'reversao_pagamento','paga');
  end loop;
  return new;
 end if;
 return new;
end $$;

-- Garante as unidades de um lote cancelado que está sendo recuperado/pago:
-- etiqueta em quarentena ativa já é dele; quarentena vencida/liberada só
-- volta se houver unidade livre AGORA (conferência e trava na mesma
-- transação, com o estoque travado). Tudo ou nada por lote (dupla exige
-- as duas). Se não houver, recusa: a programação nova tem prioridade.
create or replace function public.catalogo_garantir_unidades(p_crm_lot uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
 e public.catalogo_etiquetas%rowtype; ref record;
 v_qty integer; v_ocupado integer; v_codigo text; v_nome text;
begin
 perform 1 from public.catalogo_estoque s
  where s.catalogo_id in (select catalogo_id from public.catalogo_etiquetas
                          where crm_lot_id=p_crm_lot)
  order by s.catalogo_id for update;
 -- Formaliza vencidas deste lote antes de contar.
 perform public.catalogo_expirar_quarentenas();
 if exists (select 1 from public.catalogo_etiquetas
            where crm_lot_id=p_crm_lot and estado='paga') then
  raise exception 'Não dá para recuperar este lote: a unidade já saiu do estoque (pagamento/estorno de caixa postada). Confira com o SAC antes de prometer o item.'
    using detail=jsonb_build_object('crm_lot_id', p_crm_lot,
      'catalogo_ids', (select jsonb_agg(distinct catalogo_id)
                       from public.catalogo_etiquetas
                       where crm_lot_id=p_crm_lot and estado='paga'))::text;
 end if;
 for ref in select catalogo_id, count(*)::integer as n
            from public.catalogo_etiquetas
            where crm_lot_id=p_crm_lot and estado in ('quarentena','liberada')
            group by catalogo_id order by catalogo_id loop
  -- Quantas deste lote ainda estão protegidas pela quarentena ativa.
  declare v_protegidas integer; v_faltam integer;
  begin
   select count(*)::integer into v_protegidas from public.catalogo_etiquetas
    where crm_lot_id=p_crm_lot and catalogo_id=ref.catalogo_id
      and estado='quarentena' and quarentena_ate > now();
   v_faltam := ref.n - v_protegidas;
   if v_faltam <= 0 then continue; end if;
   select s.qty_on_hand, c.codigo, c.nome into v_qty, v_codigo, v_nome
   from public.catalogo_estoque s
   join public.catalogo_figurinhas c on c.id=s.catalogo_id
   where s.catalogo_id=ref.catalogo_id;
   v_ocupado := public.catalogo_ocupado(ref.catalogo_id);
   if coalesce(v_qty,0) - v_ocupado < v_faltam then
    raise exception 'Não dá para recuperar este lote: a quarentena de 48h do item % — % venceu e a unidade já foi reprogramada ou arrematada por outro cliente. A programação nova tem prioridade; o pagamento tardio deve virar devolução ou crédito (decisão do SAC).',
      v_codigo, v_nome
      using detail=jsonb_build_object('crm_lot_id', p_crm_lot,
        'catalogo_id', ref.catalogo_id, 'codigo', v_codigo,
        'faltam', v_faltam, 'saldo', coalesce(v_qty,0),
        'ocupado', v_ocupado,
        'disponivel', coalesce(v_qty,0)-v_ocupado)::text;
   end if;
   -- Unidade livre: reativa as etiquetas vencidas como quarentena dele
   -- (o chamador converte para comprometida/paga em seguida).
   update public.catalogo_etiquetas
      set estado='quarentena', quarentena_ate=now()+interval '48 hours',
          updated_at=now(), motivo='recuperação após quarentena com unidade livre'
    where id in (select id from public.catalogo_etiquetas
                 where crm_lot_id=p_crm_lot and catalogo_id=ref.catalogo_id
                   and estado='liberada' order by slot limit v_faltam);
  end;
 end loop;
end $$;
revoke all on function public.catalogo_garantir_unidades(uuid) from public, anon, authenticated;

drop trigger if exists lots_etiqueta_estoque on public.lots;
create trigger lots_etiqueta_estoque
 after update of status on public.lots
 for each row execute function public.lots_etiqueta_estoque();

-- Ajuste manual: não reduz abaixo do ocupado (reserva + comprometido +
-- quarentena); todo ajuste grava movimentação com motivo.
create or replace function public.catalogo_estoque_reserva_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_ocupado integer;
begin
 if new.qty_on_hand>0 then new.controlado:=true; end if;
 -- Recusa saldo abaixo do ocupado ao reduzir, ao NASCER controlado e ao
 -- VIRAR controlado (false->true): sem isso, ligar o controle com saldo
 -- menor que o já ocupado criava disponível negativo silencioso.
 if new.controlado
    and coalesce(current_setting('app.consumindo_reserva',true),'')<>'1'
    and (tg_op='INSERT' or not old.controlado
         or new.qty_on_hand<old.qty_on_hand) then
  v_ocupado:=public.catalogo_ocupado(new.catalogo_id);
  if new.qty_on_hand<v_ocupado then
   raise exception 'Saldo não pode ficar abaixo do ocupado: % un. ocupada(s) (programação, aguardando pagamento ou quarentena de 48h). Libere o lote/programação ou aguarde a quarentena antes de reduzir ou de tornar o item controlado.',
     v_ocupado;
  end if;
 end if;
 return new;
end $$;
drop trigger if exists catalogo_estoque_reserva_guard on public.catalogo_estoque;
create trigger catalogo_estoque_reserva_guard
 before insert or update of qty_on_hand, controlado on public.catalogo_estoque
 for each row execute function public.catalogo_estoque_reserva_guard();

create or replace function public.catalogo_ajustar_estoque(
  p_catalogo_id uuid, p_delta integer, p_motivo text default null, p_actor text default null)
returns integer language plpgsql security definer set search_path='' as $$
declare v_novo integer; v_antigo integer;
begin
 if public.catalogo_auth_uid() is not null then
  if not public.has_staff_write() then
   raise exception 'Sem acesso ao estoque.' using errcode='42501';
  end if;
 end if;
 if p_delta is null or p_delta=0 then raise exception 'Informe um ajuste diferente de zero.'; end if;
 insert into public.catalogo_estoque(catalogo_id) values (p_catalogo_id)
  on conflict (catalogo_id) do nothing;
 select qty_on_hand into v_antigo from public.catalogo_estoque
  where catalogo_id=p_catalogo_id for update;
 -- Delta além do saldo recusa inteiro, sem truncar para zero: truncar
 -- escondia erro de contagem e gravava delta diferente do aplicado.
 v_novo := v_antigo + p_delta;
 if v_novo < 0 then
  raise exception 'Ajuste recusado: saldo de % un. com delta de % ficaria negativo. Confira a contagem e ajuste no máximo -% un.',
    v_antigo, p_delta, v_antigo;
 end if;
 update public.catalogo_estoque set qty_on_hand=v_novo, updated_at=now()
  where catalogo_id=p_catalogo_id;
 insert into public.catalogo_movimentacoes(catalogo_id, tipo, actor, detalhe)
 values (p_catalogo_id, 'ajuste_manual',
   -- Autor derivado do auth.uid()/admin_profiles; p_actor só sem auth.
   public.catalogo_actor(p_actor),
   jsonb_build_object('de', v_antigo, 'para', v_novo, 'delta', p_delta,
     'motivo', coalesce(nullif(p_motivo,''), 'ajuste manual na tela de Estoque')));
 return v_novo;
end $$;
revoke all on function public.catalogo_ajustar_estoque(uuid,integer,text,text) from public, anon;
grant execute on function public.catalogo_ajustar_estoque(uuid,integer,text,text)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Transição (equivalência): a baixa antiga acontecia no arremate. Lotes
-- arrematados ainda aguardando pagamento, e cancelados há menos de 48h,
-- ganham etiqueta retroativa e o saldo volta por unidade: o disponível
-- não muda. Só itens controlados e só lotes encerrados a partir da
-- reserva (2026-12-27), quando a baixa no arremate passou a existir.
-- ---------------------------------------------------------------------------
do $$
declare r record; i integer; e public.catalogo_etiquetas%rowtype;
begin
 for r in
  select pl.id as program_lot_id, pl.catalogo_ids, pl.crm_lot_id,
         l.customer_id, l.status as lot_status,
         coalesce(l.payment_expired_at, l.updated_at) as cancelado_em
  from public.auction_program_lots pl
  join public.lots l on l.id = pl.crm_lot_id
  where pl.execution_status='closed' and pl.leader_cents is not null
    and coalesce(cardinality(pl.catalogo_ids),0) > 0
    and coalesce(pl.closed_at, pl.updated_at) >= timestamptz '2026-12-27 00:00:00-03'
    and (l.status='pending_payment'
         or (l.status='cancelled'
             and coalesce(l.payment_expired_at, l.updated_at) > now() - interval '48 hours'))
 loop
  for i in 1..cardinality(r.catalogo_ids) loop
   if not exists (select 1 from public.catalogo_estoque s
                  where s.catalogo_id=r.catalogo_ids[i] and s.controlado) then
    continue;
   end if;
   insert into public.catalogo_etiquetas(catalogo_id, slot, estado, program_lot_id,
     crm_lot_id, customer_id, quarentena_ate, motivo)
   values (r.catalogo_ids[i],
     (select count(*)::integer from unnest(r.catalogo_ids[1:i]) x
       where x=r.catalogo_ids[i]),
     case when r.lot_status='cancelled' then 'quarentena' else 'comprometida' end,
     r.program_lot_id, r.crm_lot_id, r.customer_id,
     case when r.lot_status='cancelled' then r.cancelado_em + interval '48 hours' end,
     'transição quarentena 48h: etiqueta retroativa, saldo devolvido')
   on conflict (program_lot_id, catalogo_id, slot) do nothing
   returning * into e;
   if e.id is not null then
    update public.catalogo_estoque set qty_on_hand=qty_on_hand+1, updated_at=now()
     where catalogo_id=e.catalogo_id;
    perform public.catalogo_registrar_movimento(e,'transicao_retroativa',null,
      jsonb_build_object('lot_status', r.lot_status));
   end if;
  end loop;
 end loop;
end $$;

-- save_auction_program idêntica à 20261227130000, exceto preservar
-- referências duplicadas (dupla do mesmo item reserva 2 unidades).
-- CONFLITO CONHECIDO (conferido em 2026-12-29): a PR91 (estoque avulsas /
-- programação reserva saldo) NÃO está na main (último merge: #104) e
-- também redefine save_auction_program. Esta migration NÃO inventa o
-- merge da PR91: quem mergear por último (PR91 ou esta PR105) precisa
-- reaplicar na função vencedora as duas mudanças — preservar duplicadas
-- de catalogo_ids (daqui, sem distinct) e as da PR91 — senão a última
-- migration a rodar sobrescreve a outra silenciosamente.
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
    -- Sem distinct: dupla do mesmo item são 2 unidades (2 etiquetas).
    coalesce((select array_agg(cid order by ord) from (
      select x::uuid cid, ord from jsonb_array_elements_text(coalesce(item->'catalogoIds','[]'::jsonb)) with ordinality as t(x,ord)
       where exists(select 1 from public.catalogo_figurinhas c where c.id=x::uuid)
      union all
      select c.id, 1000+ord from jsonb_array_elements(coalesce(item->'catalogoCodigos','[]'::jsonb)) with ordinality as t(r,ord)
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

-- Excluir lote do cliente (só não pago, via delete_unpaid_lot) libera a
-- etiqueta: nada fica ocupado por lote que não existe mais.
create or replace function public.lots_etiqueta_exclusao()
returns trigger language plpgsql security definer set search_path='' as $$
declare e public.catalogo_etiquetas%rowtype; v_de text;
begin
 -- Etiquetas primeiro: anular auction_program_lots.crm_lot_id dispara a
 -- trigger de vínculo, que desvincularia a etiqueta ainda comprometida
 -- (órfã ocupando) antes de ela ser liberada aqui.
 for e in select * from public.catalogo_etiquetas
          where crm_lot_id=old.id and estado in ('comprometida','quarentena')
          for update loop
  v_de := e.estado;
  update public.catalogo_etiquetas set estado='liberada', quarentena_ate=null,
    crm_lot_id=null, customer_id=null, updated_at=now(),
    motivo='lote do cliente excluído'
    where id=e.id returning * into e;
  -- Histórico guarda lote/cliente excluídos e o estado real de origem.
  e.crm_lot_id := old.id; e.customer_id := old.customer_id;
  perform public.catalogo_registrar_movimento(e,'liberada_exclusao_lote',v_de);
 end loop;
 -- Nada aponta para lote excluído: desvincula a programação e resolve os
 -- alertas abertos dele (senão ficam órfãos na tela para sempre).
 update public.auction_program_lots set crm_lot_id=null
  where crm_lot_id=old.id;
 update public.catalogo_alertas set resolvido_at=now()
  where crm_lot_id=old.id and resolvido_at is null;
 return old;
end $$;
drop trigger if exists lots_etiqueta_exclusao on public.lots;
create trigger lots_etiqueta_exclusao
 before delete on public.lots
 for each row execute function public.lots_etiqueta_exclusao();

-- Troca de cliente do lote: etiqueta comprometida/quarentena acompanha o
-- cliente novo (com movimento); etiqueta já paga não se move sozinha —
-- gera alerta para o SAC conferir (baixa já saiu em nome do antigo).
create or replace function public.lots_etiqueta_cliente()
returns trigger language plpgsql security definer set search_path='' as $$
declare e public.catalogo_etiquetas%rowtype;
begin
 if new.customer_id is not distinct from old.customer_id then return new; end if;
 for e in select * from public.catalogo_etiquetas
          where crm_lot_id=new.id
            and estado in ('comprometida','quarentena','paga')
          order by catalogo_id, slot for update loop
  if e.estado='paga' then
   perform public.catalogo_registrar_alerta('troca_cliente_lote_pago',
     e.catalogo_id, new.id, new.customer_id,
     'Cliente do lote trocado depois do pagamento: a etiqueta já baixada continua em nome do cliente anterior. Conferir com o SAC antes de postar ou prometer a unidade.');
  else
   update public.catalogo_etiquetas
      set customer_id=new.customer_id, updated_at=now()
    where id=e.id returning * into e;
   perform public.catalogo_registrar_movimento(e,'troca_cliente',e.estado,
     jsonb_build_object('customer_id_anterior', old.customer_id,
       'customer_id_novo', new.customer_id));
  end if;
 end loop;
 return new;
end $$;
drop trigger if exists lots_etiqueta_cliente on public.lots;
create trigger lots_etiqueta_cliente
 after update of customer_id on public.lots
 for each row execute function public.lots_etiqueta_cliente();

-- Mensagem de cancelamento avisa a data limite de recuperação (48h).
-- Idêntica à 0088, exceto o texto da notificação.
create or replace function public.expire_unpaid_auction_lot(p_lot uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare l public.lots%rowtype; v_quarentena_ate timestamptz; v_body text;
begin
 select * into l from public.lots where id=p_lot for update;
 if not found or l.status<>'pending_payment' or l.arremate_value<=0 or l.payment_due_at is null or l.payment_due_at>now() or l.paid_at is not null or l.charge_id is not null then return false;end if;
 if l.moved_at is not null or exists(select 1 from public.lot_items where lot_id=l.id and applied) or exists(select 1 from public.shipment_lots sl join public.shipments s on s.id=sl.shipment_id where sl.lot_id=l.id and s.status<>'cancelled') then return false;end if;
 update public.lots set status='cancelled',payment_expired_at=now(),updated_at=now() where id=l.id;
 -- Prazo de recuperação só é prometido se houver etiqueta em quarentena,
 -- e vale o MAIOR quarentena_ate dela (não now()+48h genérico). Sem
 -- etiqueta (item sem controle), nada de promessa de unidade guardada.
 select max(quarentena_ate) into v_quarentena_ate
   from public.catalogo_etiquetas
  where crm_lot_id=l.id and estado='quarentena';
 v_body := 'O prazo de '||l.payment_term_hours||'h do lote '||l.code||' terminou sem pagamento confirmado. O arremate foi cancelado.';
 if v_quarentena_ate is not null then
  v_body := v_body||' Sua unidade fica guardada em quarentena até '||to_char(v_quarentena_ate at time zone 'America/Sao_Paulo','DD/MM HH24:MI')||': para recuperar o lote, fale com o SAC para reabrir o Pix e pague até esse prazo; depois dele a unidade volta para o estoque e pode ser leiloada para outro cliente.';
 else
  v_body := v_body||' Se quiser tentar recuperar o lote, fale com o SAC para reabrir o Pix; a disponibilidade da unidade será conferida na hora.';
 end if;
 insert into public.customer_notifications(customer_id,kind,title,body,href,dedupe_key) values(l.customer_id,'lot_payment_expired','Lote cancelado por prazo encerrado',v_body,'/painel','auction_expired:'||l.id::text||':'||l.payment_due_at::text) on conflict do nothing;
 return true;
end $$;
revoke all on function public.expire_unpaid_auction_lot(uuid) from public,anon,authenticated;
grant execute on function public.expire_unpaid_auction_lot(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
