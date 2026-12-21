-- Checkup de frete 21/12/2026 (Daniel: "nao estou conseguindo liberar
-- ninguem por motoboy").
--
-- Causa: record_freight_consumption (criada hoje cedo) levantava
-- "Credito de frete ja consumido por outro envio ativo" sempre que a
-- fonte da obrigacao paga (charge/loja/pacotinho) ja tinha uso gravado
-- em envio de OUTRA data. Sao creditos antigos legitimos carregados
-- para 22/12 (8 clientes pagos nessa situacao): a obrigacao da data
-- esta paga, mas emissao de etiqueta e motoboy falhavam.
--
-- Correcao: a obrigacao paga/company da data e a fonte da verdade.
-- Uso antigo de outra data nao bloqueia nem e roubado (historico
-- preservado); o consumo desta data fica gravado em
-- consumed_shipment_id/consumed_at. Bloqueio continua existindo para
-- segundo pacote na MESMA data com o mesmo frete.
begin;

create or replace function public.record_freight_consumption(p_shipment uuid)
returns boolean
language plpgsql security definer set search_path='' as $$
declare
  s public.shipments%rowtype;
  o public.shipment_freight_obligations%rowtype;
  old_batch date;
  old_status text;
begin
  select * into s from public.shipments where id=p_shipment;
  if not found or s.status='cancelled' then return false; end if;
  select * into o from public.shipment_freight_obligations
   where customer_id=s.customer_id and shipping_date=s.batch_date
     and status in('paid','company')
   for update;
  if not found then return false; end if;

  -- Segundo pacote na mesma data com o mesmo frete: continua barrado.
  if o.consumed_shipment_id is not null and o.consumed_shipment_id<>s.id
     and exists(select 1 from public.shipments old
                 where old.id=o.consumed_shipment_id
                   and old.status<>'cancelled') then
    raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
  end if;

  if o.charge_id is not null then
    insert into public.shipment_freight_usage(charge_id,shipment_id,customer_id)
    values(o.charge_id,s.id,s.customer_id)
    on conflict(charge_id) do update
      set shipment_id=excluded.shipment_id,created_at=now()
      where exists(select 1 from public.shipments old
                    where old.id=shipment_freight_usage.shipment_id
                      and old.status='cancelled');
    if not exists(select 1 from public.shipment_freight_usage
                   where charge_id=o.charge_id and shipment_id=s.id) then
      select old.batch_date,old.status into old_batch,old_status
        from public.shipment_freight_usage u
        join public.shipments old on old.id=u.shipment_id
       where u.charge_id=o.charge_id;
      if old_status<>'cancelled' and old_batch=s.batch_date then
        raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
      end if;
      -- Uso em outra data: credito antigo carregado. Nao bloqueia e
      -- nao apaga o historico; o consumo fica na obrigacao abaixo.
    end if;
  elsif o.store_order_id is not null then
    insert into public.shipment_store_freight_usage(order_id,shipment_id,customer_id)
    values(o.store_order_id,s.id,s.customer_id)
    on conflict(order_id) do update
      set shipment_id=excluded.shipment_id
      where exists(select 1 from public.shipments old
                    where old.id=shipment_store_freight_usage.shipment_id
                      and old.status='cancelled');
    if not exists(select 1 from public.shipment_store_freight_usage
                   where order_id=o.store_order_id and shipment_id=s.id) then
      select old.batch_date,old.status into old_batch,old_status
        from public.shipment_store_freight_usage u
        join public.shipments old on old.id=u.shipment_id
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
        from public.envelope_orders e
        join public.shipments old on old.id=e.shipment_id
       where e.id=o.envelope_order_id;
      if old_status<>'cancelled' and old_batch=s.batch_date then
        raise exception 'O frete deste envio ja foi utilizado em outro pacote. Confira antes de emitir de novo.';
      end if;
    end if;
  elsif o.status='paid' then
    -- Pago sem fonte amarrada: quem sabe consumir o legado e a cadeia antiga.
    return false;
  end if;

  update public.shipment_freight_obligations
     set consumed_shipment_id=s.id,
         consumed_at=coalesce(consumed_at,now()),
         updated_at=now()
   where id=o.id;
  return true;
end $$;
revoke all on function public.record_freight_consumption(uuid)
  from public,anon,authenticated;

commit;
notify pgrst, 'reload schema';
