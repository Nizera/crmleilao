-- Prioridade 2 (Daniel, 28/12/2026): fechar vazamentos de estado.
-- Regras confirmadas:
-- * Obrigacao nasce no primeiro produto fisico da data de envio,
--   seja leilao, rifa, pacotinho ou loja.
-- * Adiar UM item: origem mantem sua obrigacao e o item adiado cobra
--   o frete da nova data se nela nao houver pago/empresa.
-- * Adiar TODA a mercadoria: obrigacao acompanha, sem recobrar.
-- * Toda caixa que sai consome; cancelar etiqueta nunca cria devido
--   duplicado; reservada com Pix aprovado destrava, expirado volta.
-- * Excecoes visiveis e auditoria de toda mudanca da obrigacao.
-- Nao limpa as obrigacoes pagas antigas sem consumo: lista separada
-- para decisao do Daniel, uma a uma.

-- Auditoria da obrigacao.
create table if not exists public.shipment_freight_obligation_audit(
  id uuid primary key default gen_random_uuid(),
  obligation_id uuid,
  customer_id uuid,
  action text not null,
  old_status text, new_status text,
  old_shipping_date date, new_shipping_date date,
  actor uuid,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists freight_obligation_audit_customer_idx
  on public.shipment_freight_obligation_audit(customer_id,created_at desc);
alter table public.shipment_freight_obligation_audit enable row level security;
revoke all on public.shipment_freight_obligation_audit from public,anon,authenticated;
grant all on public.shipment_freight_obligation_audit to service_role;

create or replace function public.audit_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.shipment_freight_obligation_audit(
    obligation_id,customer_id,action,old_status,new_status,
    old_shipping_date,new_shipping_date,actor,reason)
  values(
    coalesce(new.id,old.id),coalesce(new.customer_id,old.customer_id),
    lower(tg_op),
    case when tg_op='INSERT' then null else old.status end,
    case when tg_op='DELETE' then null else new.status end,
    case when tg_op='INSERT' then null else old.shipping_date end,
    case when tg_op='DELETE' then null else new.shipping_date end,
    auth.uid(),
    case when tg_op='DELETE' then old.reason else new.reason end);
  return coalesce(new,old);
end $$;
revoke all on function public.audit_freight_obligation() from public,anon,authenticated,service_role;
drop trigger if exists audit_freight_obligation on public.shipment_freight_obligations;
create trigger audit_freight_obligation
  after insert or update or delete on public.shipment_freight_obligations
  for each row execute function public.audit_freight_obligation();

-- Consumo obrigatorio: pago sem fonte amarrada tambem consome na
-- obrigacao (era o buraco do credito fantasma Ivan/Alan).
create or replace function public.record_freight_consumption(p_shipment uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare s public.shipments%rowtype; o public.shipment_freight_obligations%rowtype;
  old_batch date; old_status text;
begin
  select * into s from public.shipments where id=p_shipment;
  if not found or s.status='cancelled' then return false; end if;
  select * into o from public.shipment_freight_obligations
   where customer_id=s.customer_id and shipping_date=s.batch_date
     and status in('paid','company') for update;
  if not found then return false; end if;
  if o.consumed_shipment_id is not null and o.consumed_shipment_id<>s.id
     and exists(select 1 from public.shipments old
                 where old.id=o.consumed_shipment_id and old.status<>'cancelled') then
    raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
  end if;
  if o.charge_id is not null then
    insert into public.shipment_freight_usage(charge_id,shipment_id,customer_id)
    values(o.charge_id,s.id,s.customer_id)
    on conflict(charge_id) do update set shipment_id=excluded.shipment_id,created_at=now()
      where exists(select 1 from public.shipments old
                    where old.id=shipment_freight_usage.shipment_id and old.status='cancelled');
    if not exists(select 1 from public.shipment_freight_usage
                   where charge_id=o.charge_id and shipment_id=s.id) then
      select old.batch_date,old.status into old_batch,old_status
        from public.shipment_freight_usage u join public.shipments old on old.id=u.shipment_id
       where u.charge_id=o.charge_id;
      if old_status<>'cancelled' and old_batch=s.batch_date then
        raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
      end if;
    end if;
  elsif o.store_order_id is not null then
    insert into public.shipment_store_freight_usage(order_id,shipment_id,customer_id)
    values(o.store_order_id,s.id,s.customer_id)
    on conflict(order_id) do update set shipment_id=excluded.shipment_id
      where exists(select 1 from public.shipments old
                    where old.id=shipment_store_freight_usage.shipment_id and old.status='cancelled');
    if not exists(select 1 from public.shipment_store_freight_usage
                   where order_id=o.store_order_id and shipment_id=s.id) then
      select old.batch_date,old.status into old_batch,old_status
        from public.shipment_store_freight_usage u join public.shipments old on old.id=u.shipment_id
       where u.order_id=o.store_order_id;
      if old_status<>'cancelled' and old_batch=s.batch_date then
        raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
      end if;
    end if;
  elsif o.envelope_order_id is not null then
    update public.envelope_orders e set shipment_id=s.id
     where e.id=o.envelope_order_id
       and (e.shipment_id is null or e.shipment_id=s.id
            or exists(select 1 from public.shipments old
                       where old.id=e.shipment_id and old.status='cancelled'));
    if not exists(select 1 from public.envelope_orders
                   where id=o.envelope_order_id and shipment_id=s.id) then
      select old.batch_date,old.status into old_batch,old_status
        from public.envelope_orders e join public.shipments old on old.id=e.shipment_id
       where e.id=o.envelope_order_id;
      if old_status<>'cancelled' and old_batch=s.batch_date then
        raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
      end if;
    end if;
  end if;
  update public.shipment_freight_obligations
     set consumed_shipment_id=s.id,consumed_at=coalesce(consumed_at,now()),updated_at=now()
   where id=o.id;
  return true;
end $$;
revoke all on function public.record_freight_consumption(uuid) from public,anon,authenticated;
grant execute on function public.record_freight_consumption(uuid) to service_role;

-- Toda saida consome na mesma transacao, mesmo se claim foi pulado:
-- etiqueta liberada, postada, entregue, motoboy entregue.
create or replace function public.consume_freight_on_shipment_exit()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status in('released','posted','delivered')
     and (tg_op='INSERT' or old.status is distinct from new.status
          or old.batch_date is distinct from new.batch_date) then
    perform public.record_freight_consumption(new.id);
  end if;
  return new;
end $$;
revoke all on function public.consume_freight_on_shipment_exit() from public,anon,authenticated,service_role;
drop trigger if exists zz_consume_freight_on_exit on public.shipments;
create trigger zz_consume_freight_on_exit
  after insert or update of status,batch_date on public.shipments
  for each row execute function public.consume_freight_on_shipment_exit();

-- Cancelar etiqueta: libera consumo e nunca deixa devido duplicado
-- onde ja existe pago/empresa na mesma data.
create or replace function public.release_freight_consumption_on_cancel()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='cancelled' and old.status is distinct from 'cancelled' then
    update public.shipment_freight_obligations
       set consumed_shipment_id=null,consumed_at=null,updated_at=now()
     where consumed_shipment_id=new.id;
    update public.shipment_freight_obligations d
       set status='cancelled',updated_at=now(),
           reason=coalesce(d.reason,'')||' Cancelada: ja existe frete pago/empresa na data.'
     where d.customer_id=new.customer_id and d.shipping_date=new.batch_date
       and d.status='due'
       and exists(select 1 from public.shipment_freight_obligations p
                   where p.customer_id=d.customer_id
                     and p.shipping_date=d.shipping_date
                     and p.status in('paid','company'));
  end if;
  return new;
end $$;
revoke all on function public.release_freight_consumption_on_cancel() from public,anon,authenticated,service_role;
drop trigger if exists zz_release_freight_consumption on public.shipments;
create trigger zz_release_freight_consumption
  after update of status on public.shipments
  for each row execute function public.release_freight_consumption_on_cancel();

-- Varredura de reservadas: aprovado destrava, expirado/cancelado volta.
create or replace function public.freight_obligation_sync(p_customer uuid,p_day date)
returns void language plpgsql security definer set search_path='' as $$
begin
  update public.shipment_freight_obligations o
     set status='paid',paid_at=coalesce(o.paid_at,now()),updated_at=now()
   where o.customer_id=p_customer and o.shipping_date=p_day and o.status='reserved'
     and ((o.charge_id is not null and exists(select 1 from public.charges c
            where c.id=o.charge_id and c.status='approved'))
       or (o.store_order_id is not null and exists(select 1 from public.store_orders s
            where s.id=o.store_order_id and s.payment_status='paid'))
       or (o.envelope_order_id is not null and exists(select 1 from public.envelope_orders e
            where e.id=o.envelope_order_id and e.status='paid')));
  update public.shipment_freight_obligations o
     set status='due',reserved_modality=null,charge_id=null,
         store_order_id=null,envelope_order_id=null,updated_at=now()
   where o.customer_id=p_customer and o.shipping_date=p_day and o.status='reserved'
     and ((o.charge_id is not null and not exists(select 1 from public.charges c
            where c.id=o.charge_id and c.status in('pending','in_process','approved')))
       or (o.store_order_id is not null and not exists(select 1 from public.store_orders s
            where s.id=o.store_order_id and s.payment_status in('creating','pending','partially_refunded','payment_review','paid')))
       or (o.envelope_order_id is not null and not exists(select 1 from public.envelope_orders e
            where e.id=o.envelope_order_id and e.status in('creating','pending','review','paid'))));
end $$;
revoke all on function public.freight_obligation_sync(uuid,date) from public,anon,authenticated;
grant execute on function public.freight_obligation_sync(uuid,date) to service_role;

create or replace function public.freight_reserved_sweep()
returns integer language plpgsql security definer set search_path='' as $$
declare r record; n integer:=0;
begin
  for r in select customer_id,shipping_date from public.shipment_freight_obligations
            where status='reserved' loop
    perform public.freight_obligation_sync(r.customer_id,r.shipping_date);
    n:=n+1;
  end loop;
  return n;
end $$;
revoke all on function public.freight_reserved_sweep() from public,anon,authenticated;
grant execute on function public.freight_reserved_sweep() to service_role;

-- Primeiro produto fisico da loja tambem nasce com obrigacao da data,
-- mesmo com freight_amount zero na tela; troca de data segue adiamento
-- parcial/total. Reposicao/external continua fora desta funcao.
create or replace function public.ensure_store_freight_obligation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.shipping_date is null
     or not exists(select 1 from public.store_order_items i
                    where i.order_id=new.id and i.delivery_kind='physical')
  then return new; end if;
  if tg_op='UPDATE' and old.shipping_date is distinct from new.shipping_date
     and old.shipping_date is not null then
    perform public.freight_obligation_on_date_change(
      new.customer_id,old.shipping_date,new.shipping_date,'store');
  else
    perform public.freight_obligation_ensure(new.customer_id,new.shipping_date,'store');
  end if;
  return new;
end $$;
revoke all on function public.ensure_store_freight_obligation() from public,anon,authenticated,service_role;
drop trigger if exists ensure_store_freight_obligation on public.store_orders;
create trigger ensure_store_freight_obligation
  after insert or update of shipping_date on public.store_orders
  for each row execute function public.ensure_store_freight_obligation();

-- Excecoes visiveis para checklist segunda/terca.
create or replace function public.freight_exceptions(p_day date default null)
returns table(kind text,customer_id uuid,shipping_date date,detail text)
language sql stable security definer set search_path='' as $$
  -- Devido sem obrigacao: item despachavel na data, nenhuma ativa.
  select 'due_without_obligation',x.customer_id,x.shipping_date,
         'Item despachavel sem obrigacao ativa na data'
    from (
      select customer_id,shipping_date from public.lots
       where status in('paid','pending_payment') and shipped_at is null
         and (arremate_value>0 or voucher_amount>0)
      union
      select customer_id,shipping_date from public.logistics_pending
       where cancelled_at is null and source_kind in('raffle','envelope')
    ) x
   where x.shipping_date is not null
     and (p_day is null or x.shipping_date=p_day)
     and not exists(select 1 from public.shipment_freight_obligations o
                     where o.customer_id=x.customer_id
                       and o.shipping_date=x.shipping_date
                       and o.status in('due','reserved','paid','company'))
  union all
  -- Obrigacao devida/reservada sem item despachavel na data.
  select 'obligation_without_item',o.customer_id,o.shipping_date,
         'Obrigacao '||o.status||' sem item despachavel na data'
    from public.shipment_freight_obligations o
   where o.status in('due','reserved')
     and (p_day is null or o.shipping_date=p_day)
     and not exists(select 1 from public.lots l
                     where l.customer_id=o.customer_id
                       and l.shipping_date=o.shipping_date
                       and l.status in('paid','pending_payment') and l.shipped_at is null)
     and not exists(select 1 from public.logistics_pending p
                     where p.customer_id=o.customer_id
                       and p.shipping_date=o.shipping_date and p.cancelled_at is null)
     and not exists(select 1 from public.store_orders so
                     where so.customer_id=o.customer_id
                       and so.shipping_date=o.shipping_date
                       and so.payment_status='paid'
                       and so.fulfillment_status<>'fulfilled')
  union all
  -- Reservada travada: fonte aprovada ou morta.
  select 'reserved_stuck',o.customer_id,o.shipping_date,
         'Reservada com fonte aprovada ou expirada/cancelada'
    from public.shipment_freight_obligations o
   where o.status='reserved'
     and (p_day is null or o.shipping_date=p_day)
     and ((o.charge_id is not null and not exists(select 1 from public.charges c
            where c.id=o.charge_id and c.status in('pending','in_process')))
       or (o.store_order_id is not null and not exists(select 1 from public.store_orders s
            where s.id=o.store_order_id and s.payment_status in('creating','pending','partially_refunded','payment_review')))
       or (o.envelope_order_id is not null and not exists(select 1 from public.envelope_orders e
            where e.id=o.envelope_order_id and e.status in('creating','pending','review'))))
  union all
  -- Pago passado sem consumo: decisao manual, nunca limpeza automatica.
  select 'paid_past_unconsumed',o.customer_id,o.shipping_date,
         'Pago em data passada sem consumo registrado'
    from public.shipment_freight_obligations o
   where o.status='paid' and o.consumed_at is null
     and o.shipping_date<(now() at time zone 'America/Sao_Paulo')::date
     and (p_day is null or o.shipping_date=p_day);
$$;
revoke all on function public.freight_exceptions(date) from public,anon,authenticated;
grant execute on function public.freight_exceptions(date) to service_role;
