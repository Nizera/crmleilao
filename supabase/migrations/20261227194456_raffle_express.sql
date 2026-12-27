begin;
-- Dados de contato e de autenticação nunca entram nas leituras públicas de raffle_orders.
create table public.raffle_challenges (
 id uuid primary key default gen_random_uuid(), phone text not null unique,
 expires_at timestamptz not null default now()+interval '5 minutes',
 claimed_at timestamptz, used_at timestamptz
);
create table public.raffle_express (
 order_id uuid primary key references public.raffle_orders(id),
 actor uuid, phone text not null, payer_email text not null, notify boolean not null,
 created_at timestamptz not null default now()
);
create table public.raffle_messages (
 event text primary key, order_id uuid not null references public.raffle_express(order_id),
 kind text not null check(kind in ('reservation','reminder','paid','winner')),
 award_id uuid, ready_at timestamptz not null default now(), claimed_at timestamptz,
 result text check(result in ('sent','skipped','uncertain'))
);
create index raffle_messages_pending on public.raffle_messages(ready_at) where claimed_at is null;
alter table public.raffle_challenges enable row level security;
alter table public.raffle_express enable row level security;
alter table public.raffle_messages enable row level security;
revoke all on public.raffle_challenges,public.raffle_express,public.raffle_messages from public,anon,authenticated;
grant all on public.raffle_challenges,public.raffle_express,public.raffle_messages to service_role;

-- O servidor compara o código antes de reivindicar o desafio. Somente um
-- UPDATE pode trocar o mesmo desafio por uma autorização temporária.
create function public.consume_raffle_challenge(p_id uuid,p_phone text)
returns bigint language sql security invoker set search_path='' as $$
 update public.raffle_challenges
 set used_at=now(),expires_at=now()+interval '10 minutes'
 where id=p_id and phone=p_phone and used_at is null and expires_at>now()
 returning floor(extract(epoch from expires_at)*1000)::bigint
$$;
revoke all on function public.consume_raffle_challenge(uuid,text) from public,anon,authenticated;
grant execute on function public.consume_raffle_challenge(uuid,text) to service_role;

-- A chamada parte apenas do servidor após o OTP ou a autenticação da equipe.
create function public.raffle_identity(p_phones text[],p_email text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare ids uuid[]; cid uuid; contact text;
begin
 select array_agg(id) into ids from public.customers where phone_e164=any(p_phones);
 if cardinality(ids)>1 then raise exception 'IDENTITY_CONFLICT'; end if;
 cid:=ids[1];
 if cid is null then return null; end if;
 select lower(nullif(trim(email),'')) into contact from public.customers where id=cid and phone_e164=p_phones[1] for update;
 if not found then raise exception 'IDENTITY_CONFLICT'; end if;
 if contact is null then
  select e.payer_email into contact from public.raffle_express e join public.raffle_orders o on o.id=e.order_id
   where o.customer_id=cid order by e.created_at desc limit 1;
 end if;
 if contact is distinct from p_email or exists(select 1 from public.customer_access_state where customer_id=cid and blocked_at is not null)
 then raise exception 'IDENTITY_CONFLICT'; end if;
 return cid;
end; $$;

-- Não estende o acesso a pedidos antigos sem identidade confirmada.
create function public.raffle_guest_orders(p_phones text[],p_email text,p_page integer)
returns table(id uuid,code text,title text,amount numeric,status text,numbers integer[],reservation_expires_at timestamptz,created_at timestamptz)
language plpgsql security invoker set search_path='' as $$
declare cid uuid;
begin
 cid:=public.raffle_identity(p_phones,p_email);
 if cid is null or p_page not between 0 and 10000 then raise exception 'IDENTITY_CONFLICT'; end if;
 return query select o.id,o.code,c.title,o.amount,o.status,o.numbers,o.reservation_expires_at,o.created_at
 from public.raffle_orders o join public.raffle_campaigns c on c.id=o.campaign_id
 join public.customers u on u.id=o.customer_id left join public.raffle_express e on e.order_id=o.id
 where o.customer_id=cid and (lower(trim(u.email))=p_email or (e.payer_email=p_email and e.phone=p_phones[1]))
 order by o.created_at desc,o.id limit 10 offset p_page*10;
end; $$;
revoke all on function public.raffle_guest_orders(text[],text,integer) from public,anon,authenticated;
grant execute on function public.raffle_guest_orders(text[],text,integer) to service_role;

create function public.reserve_raffle_express(
 p_campaign uuid,p_key uuid,p_numbers integer[],p_quantity integer,p_unit numeric,p_total numeric,
 p_actor uuid,p_selected uuid,p_name text,p_phones text[],p_email text,p_notify boolean
) returns uuid language plpgsql security invoker set search_path='' as $$
declare c public.raffle_campaigns%rowtype; customer uuid; existing public.raffle_orders%rowtype;
 ns integer[]; qty integer; oid uuid; price numeric; tier_min integer; saved_phone text; saved_email text;
begin
 if p_actor is not null and not exists(select 1 from public.admin_profiles where id=p_actor and role in ('owner','staff'))
 then raise exception 'Acesso negado.'; end if;
 if p_selected is not null then
  if p_actor is null then raise exception 'Acesso negado.'; end if;
  select id,phone_e164,lower(nullif(trim(email),'')) into customer,saved_phone,saved_email
   from public.customers where id=p_selected for update;
  if customer is null or saved_phone<>p_phones[1] then raise exception 'IDENTITY_CONFLICT'; end if;
  if saved_email is null then
   select e.payer_email into saved_email from public.raffle_express e join public.raffle_orders o on o.id=e.order_id
   where o.customer_id=customer order by e.created_at desc limit 1;
  end if;
  if saved_email is not null and nullif(p_email,'') is not null and saved_email<>p_email then raise exception 'IDENTITY_CONFLICT'; end if;
  p_email:=coalesce(saved_email,p_email);
 else
  perform pg_advisory_xact_lock(hashtextextended((select min(v) from unnest(p_phones) v),1));
  customer:=public.raffle_identity(p_phones,p_email);
  if customer is null then
   if exists(select 1 from public.customers where lower(trim(email))=p_email) or length(coalesce(trim(p_name),''))<2
   then raise exception 'IDENTITY_CONFLICT'; end if;
   -- E-mail do Pix não verificado não pode habilitar login por e-mail.
   insert into public.customers(phone_e164,name) values(p_phones[1],trim(p_name)) returning id into customer;
  elsif p_actor is not null and not exists(select 1 from public.raffle_orders where customer_id=customer and request_key=p_key)
  then raise exception 'IDENTITY_CONFLICT'; end if;
 end if;
 if nullif(trim(p_email),'') is null or exists(select 1 from public.customer_access_state where customer_id=customer and blocked_at is not null)
 then raise exception 'IDENTITY_CONFLICT'; end if;
 -- Mesmas regras de alocação de 0071, inclusive a trava compartilhada com o checkout do painel.
 if p_key is null then raise exception 'Pedido inválido.'; end if;
 select * into c from public.raffle_campaigns where id=p_campaign for update;
 if not found then raise exception 'Campanha não encontrada.'; end if;
 select * into existing from public.raffle_orders where customer_id=customer and request_key=p_key;
 if found then
  if existing.campaign_id<>p_campaign then raise exception 'Chave de pedido já utilizada.'; end if;
  return existing.id;
 end if;
 if not coalesce((select purchases_enabled from public.raffle_settings where id=true),false) then raise exception 'As compras de cotas ainda não foram liberadas.'; end if;
 if c.archived_at is not null or c.status<>'open' then raise exception 'Esta campanha não está recebendo reservas.'; end if;
 if exists(select 1 from public.raffle_orders where campaign_id=c.id and customer_id=customer and status in ('creating','pending','review')) then raise exception 'Você já tem uma reserva aberta nesta campanha. Retome em Minhas cotas.'; end if;
 if p_numbers is not null then
  if c.selection_mode='automatic' then raise exception 'Esta campanha usa seleção automática.'; end if;
  qty:=cardinality(p_numbers);
  if qty is null or array_ndims(p_numbers)<>1 or qty<> (select count(distinct x) from unnest(p_numbers) x) then raise exception 'Cotas repetidas ou inválidas.'; end if;
  if exists(select 1 from unnest(p_numbers) x where x is null or x<0 or x>=c.total_numbers) then raise exception 'Cota fora do intervalo.'; end if;
  ns:=p_numbers;
 else
  if c.selection_mode='manual' then raise exception 'Escolha os números desta campanha.'; end if;
  qty:=p_quantity;
 end if;
 if qty is null or qty<c.min_quantity or qty>c.max_quantity then raise exception 'Quantidade fora dos limites da campanha.'; end if;
 if ns is null then
  select array_agg(x.number order by x.number) into ns from (select g as number from generate_series(0,c.total_numbers-1) g
   where not exists(select 1 from public.raffle_allocations a where a.campaign_id=c.id and a.number=g)
   order by gen_random_uuid() limit qty) x;
 end if;
 if coalesce(cardinality(ns),0)<>qty or exists(select 1 from public.raffle_allocations where campaign_id=c.id and number=any(ns)) then raise exception 'Algumas cotas acabaram de ser reservadas. Atualize e escolha novamente.'; end if;
 select t.unit_price,t.min_quantity into price,tier_min from jsonb_to_recordset(c.price_tiers) as t(min_quantity integer,unit_price numeric) where t.min_quantity<=qty order by t.min_quantity desc limit 1;
 price:=coalesce(price,c.unit_price);
 if price*qty is distinct from p_total or price is distinct from p_unit then raise exception 'Preço alterado. Confira o total novamente.'; end if;
 insert into public.raffle_orders(campaign_id,customer_id,request_key,amount,numbers,base_unit_price,applied_unit_price,discount_amount,price_tier_min)
 values(c.id,customer,p_key,price*qty,ns,c.unit_price,price,(c.unit_price-price)*qty,tier_min) returning id into oid;
 insert into public.raffle_allocations(campaign_id,number,order_id) select c.id,x,oid from unnest(ns) x;

 insert into public.raffle_express(order_id,actor,phone,payer_email,notify)
 values(oid,p_actor,p_phones[1],p_email,p_notify);
 if p_notify then
  insert into public.raffle_messages(event,order_id,kind,ready_at) values
   ('reservation:'||oid,oid,'reservation',now()),
   ('reminder:'||oid,oid,'reminder',(select reservation_expires_at-interval '3 minutes' from public.raffle_orders where id=oid));
 end if;
 return oid;
end; $$;

-- Fila durável. Nenhum gatilho no pagamento ou na entrega do prêmio.
create function public.raffle_dispatch() returns setof public.raffle_messages
language plpgsql security invoker set search_path='' as $$
begin
 delete from public.raffle_challenges where expires_at<now();
 insert into public.raffle_messages(event,order_id,kind)
 select 'paid:'||o.id,o.id,'paid' from public.raffle_orders o join public.raffle_express e on e.order_id=o.id
 where e.notify and o.status='paid' and o.paid_at>now()-interval '1 day' on conflict do nothing;
 insert into public.raffle_messages(event,order_id,kind,award_id)
 select 'winner:'||a.id,a.order_id,'winner',a.id from public.raffle_awards a
 join public.raffle_express e on e.order_id=a.order_id join public.raffle_orders o on o.id=a.order_id
 join public.logistics_pending l on l.id=a.logistics_id
 where e.notify and o.status='paid' and l.cancelled_at is null and a.created_at>now()-interval '1 day' on conflict do nothing;
 return query with batch as (
  select event from public.raffle_messages where claimed_at is null and ready_at<=now()
   order by ready_at limit 10 for update skip locked
 ) update public.raffle_messages m set claimed_at=now() from batch where m.event=batch.event returning m.*;
end; $$;

create function public.raffle_origin_stats(p_campaign uuid)
returns table(channel text,reservations bigint,paid bigint,revenue numeric)
language sql stable security invoker set search_path='' as $$
 select case when e.order_id is null then 'Painel' when e.actor is null then 'WhatsApp' else 'Equipe' end,
 count(*),count(*) filter(where o.status='paid'),coalesce(sum(o.amount) filter(where o.status='paid'),0)
 from public.raffle_orders o left join public.raffle_express e on e.order_id=o.id where o.campaign_id=p_campaign group by 1
$$;

revoke all on function public.raffle_identity(text[],text),public.reserve_raffle_express(uuid,uuid,integer[],integer,numeric,numeric,uuid,uuid,text,text[],text,boolean),public.raffle_dispatch(),public.raffle_origin_stats(uuid) from public,anon,authenticated;
grant execute on function public.raffle_identity(text[],text),public.reserve_raffle_express(uuid,uuid,integer[],integer,numeric,numeric,uuid,uuid,text,text[],text,boolean),public.raffle_dispatch(),public.raffle_origin_stats(uuid) to service_role;
commit;
