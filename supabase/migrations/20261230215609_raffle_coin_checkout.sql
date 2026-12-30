begin;
alter table public.raffle_campaigns
 add payment_mode text not null default 'pix' check(payment_mode in ('pix','coins','both')),
 add coin_price numeric(10,2),
 add coin_tiers jsonb not null default '[]',
 add check(case when payment_mode='pix' then coin_price is null else coin_price is not null and coin_price between 0.01 and 10000 end);
alter table public.raffle_orders drop constraint raffle_orders_amount_check,
 add coin_amount numeric(12,2) not null default 0,
 add coin_refunded_at timestamptz,
 add check((amount>0 and coin_amount=0 and coin_refunded_at is null) or
 (amount=0 and coin_amount>0 and mp_order_id is null and ((status='paid' and coin_refunded_at is null) or (status='cancelled' and coin_refunded_at is not null))));
alter table public.loyalty_ledger drop constraint loyalty_ledger_source_check;
alter table public.loyalty_ledger add constraint loyalty_ledger_source_check check(
 (kind='earned' and points>0 and num_nonnulls(lot_id,raffle_order_id)=1 and num_nonnulls(redemption_id,store_order_id,voucher_id)=0)
 or(kind='spent' and points<0 and lot_id is null and num_nonnulls(raffle_order_id,redemption_id,store_order_id,voucher_id)=1)
 or(kind='reversal' and num_nonnulls(lot_id,raffle_order_id)=1 and num_nonnulls(redemption_id,store_order_id,voucher_id)=0 and (raffle_order_id is null or points<0))
 or(kind='adjustment' and raffle_order_id is not null and points>0 and num_nonnulls(lot_id,redemption_id,store_order_id,voucher_id)=0)
 or(kind='adjustment' and lot_id is null and raffle_order_id is null and redemption_id is null and voucher_id is null)
);


create function public.guard_raffle_currency() returns trigger language plpgsql security definer set search_path='' as $$
declare mode text;
begin
 select payment_mode into mode from public.raffle_campaigns where id=new.campaign_id for update;
 if (mode='coins' and new.coin_amount=0) or (mode='pix' and new.coin_amount>0) then raise exception 'Forma de pagamento indisponível.'; end if;
 return new;
end;$$;
create trigger guard_raffle_currency before insert on public.raffle_orders for each row execute function public.guard_raffle_currency();

create function public.save_raffle_prices(p_data jsonb,p_tiers jsonb,p_campaign uuid default null,p_expected jsonb default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare cid uuid; c public.raffle_campaigns%rowtype; mode text:=p_data->>'payment_mode'; price numeric:=(p_data->>'coin_price')::numeric;
 tiers jsonb:=coalesce(p_data->'coin_tiers','[]'); t jsonb; prev numeric:=price; n integer:=1;
begin
 if public.has_staff_write() is not true or auth.uid() is null then raise exception 'Acesso negado.';end if;
 if p_campaign is null then
  cid:=public.save_raffle_campaign_with_promotions(p_data,p_tiers);
 else
  select * into c from public.raffle_campaigns where id=p_campaign for update;
  if c.payment_mode is distinct from (p_expected->>'payment_mode') or c.coin_price is distinct from (p_expected->>'coin_price')::numeric or c.coin_tiers is distinct from p_expected->'coin_tiers' then raise exception 'Atualize a campanha.';end if;
  if (c.payment_mode<>mode or c.coin_price is distinct from price) and exists(select from public.raffle_orders where campaign_id=p_campaign) then raise exception 'Pagamento bloqueado após a primeira reserva.';end if;
  perform public.edit_raffle_campaign(p_campaign,p_data,p_expected);
  cid:=p_campaign;
 end if;
 if jsonb_array_length(tiers)>10 or (mode='pix' and tiers<>'[]') then raise exception 'Faixas inválidas.';end if;
 for t in select value from jsonb_array_elements(tiers) loop
  if not coalesce((t->>'min_quantity')::numeric between n+1 and (p_data->>'max_quantity')::integer and (t->>'min_quantity')::numeric=trunc((t->>'min_quantity')::numeric) and (t->>'unit_price')::numeric between 0.01 and prev-0.01 and round((t->>'unit_price')::numeric,2)=(t->>'unit_price')::numeric,false) then raise exception 'Faixa inválida.';end if;
  n:=(t->>'min_quantity')::integer;prev:=(t->>'unit_price')::numeric;
 end loop;
 update public.raffle_campaigns set payment_mode=mode,coin_price=price,coin_tiers=tiers where id=cid;
 return cid;
end;$$;
create or replace function public.buy_raffle_coins(p_expected_amount numeric,p_campaign uuid,p_key uuid,p_numbers integer[] default null,p_quantity integer default null) returns uuid language plpgsql security definer set search_path='' as $$
declare c public.raffle_campaigns%rowtype; customer uuid; existing public.raffle_orders%rowtype; ns integer[]; qty integer; oid uuid; price numeric; tier_min integer; prize record;
begin
 customer:=public.current_customer_id();
 if customer is null then raise exception 'Acesso negado.' using errcode='42501'; end if;
 if p_key is null then raise exception 'Pedido inválido.'; end if;
 select * into c from public.raffle_campaigns where id=p_campaign for update;
 if not found then raise exception 'Campanha não encontrada.'; end if;
 select * into existing from public.raffle_orders where customer_id=customer and request_key=p_key;
 if found then
  if existing.campaign_id<>p_campaign or existing.coin_amount=0 or existing.coin_amount is distinct from p_expected_amount or (p_numbers is not null and existing.numbers<>p_numbers) or (p_numbers is null and cardinality(existing.numbers) is distinct from p_quantity) then raise exception 'Chave de pedido já utilizada.'; end if;
  return existing.id;
 end if;
 if not coalesce((select purchases_enabled from public.raffle_settings where id=true),false) then raise exception 'As compras de cotas ainda não foram liberadas.'; end if;
 if c.archived_at is not null or c.status<>'open' then raise exception 'Esta campanha não está recebendo reservas.'; end if;
 if not exists(select 1 from public.customers where id=customer and nullif(btrim(email),'') is not null) then raise exception 'Preencha seu e-mail no cadastro antes de comprar.'; end if;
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

 if c.payment_mode='pix' or not exists(select from public.loyalty_settings where id and active) then raise exception 'CaraCoins indisponíveis.';end if;
 select t.unit_price,t.min_quantity into price,tier_min from jsonb_to_recordset(c.coin_tiers) t(min_quantity integer,unit_price numeric) where t.min_quantity<=qty order by t.min_quantity desc limit 1;
 price:=coalesce(price,c.coin_price);
 if price*qty is distinct from p_expected_amount then raise exception 'Preço alterado. Atualize a página.';end if;
 perform 1 from public.customers where id=customer for update;
 if public.get_customer_loyalty_balance(customer)<price*qty then raise exception 'Saldo insuficiente.';end if;
 insert into public.raffle_orders(campaign_id,customer_id,request_key,amount,numbers,coin_amount,status,paid_at,price_tier_min)
 values(c.id,customer,p_key,0,ns,price*qty,'paid',now(),tier_min) returning id into oid;
 insert into public.loyalty_ledger(customer_id,points,kind,raffle_order_id,note) values(customer,-price*qty,'spent',oid,'Rifa · '||c.title);
 insert into public.raffle_allocations(campaign_id,number,order_id) select c.id,x,oid from unnest(ns) x;
 for prize in select id,number from public.raffle_prizes where campaign_id=c.id and kind='instant' and number=any(ns) loop
  perform public.materialize_raffle_award(prize.id,oid,prize.number);
 end loop;
 if (select coalesce(sum(cardinality(numbers)),0) from public.raffle_orders where campaign_id=c.id and status='paid')>=c.total_numbers then
  update public.raffle_campaigns set status='paused' where id=c.id;
 end if;
 return oid;
end;$$;

create function public.refund_raffle_coins(p_order uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.raffle_orders%rowtype;
begin
 if public.has_staff_write() is not true or auth.uid() is null then raise exception 'Acesso negado.';end if;
 perform 1 from public.raffle_campaigns where id=(select campaign_id from public.raffle_orders where id=p_order) and status='paused' for update;
 if not found then raise exception 'Pause a campanha antes do estorno.';end if;
 select * into o from public.raffle_orders where id=p_order for update;
 if o.coin_refunded_at is not null then return;end if;
 if o.coin_amount<=0 or o.status<>'paid' or exists(select from public.raffle_awards where order_id=o.id) then raise exception 'Pedido não elegível para estorno automático.';end if;
 insert into public.loyalty_ledger(customer_id,points,kind,raffle_order_id,note) values(o.customer_id,o.coin_amount,'adjustment',o.id,'Estorno · '||o.code);
 update public.raffle_orders set status='cancelled',coin_refunded_at=now() where id=o.id;
 delete from public.raffle_allocations where order_id=o.id;
 insert into public.raffle_events(campaign_id,actor,action) values(o.campaign_id,auth.uid(),'Estorno CaraCoins · '||o.code);
end;$$;
revoke all on function public.buy_raffle_coins(numeric,uuid,uuid,integer[],integer) from public,anon;
grant execute on function public.buy_raffle_coins(numeric,uuid,uuid,integer[],integer) to authenticated;
revoke all on function public.save_raffle_prices(jsonb,jsonb,uuid,jsonb) from public,anon;
grant execute on function public.save_raffle_prices(jsonb,jsonb,uuid,jsonb) to authenticated;
revoke all on function public.refund_raffle_coins(uuid) from public,anon;
grant execute on function public.refund_raffle_coins(uuid) to authenticated;
create or replace function public.duplicate_raffle_campaign_before_buyer_bonus(p_source uuid, p_request uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare c public.raffle_campaigns%rowtype; destination uuid; owner_id uuid;
begin
 if public.has_staff_write() is not true then raise exception 'Acesso negado.' using errcode='42501'; end if;
 if p_request is null then raise exception 'Identificador da duplicação obrigatório.'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request::text, 0));
 select id,created_by into destination,owner_id from public.raffle_campaigns where duplication_key=p_request;
 if found then
  if owner_id is distinct from auth.uid() then raise exception 'Acesso negado.' using errcode='42501'; end if;
  return destination;
 end if;
 select * into c from public.raffle_campaigns where id=p_source for share;
 if not found or c.status<>'closed' then raise exception 'Somente campanhas encerradas ou apuradas podem ser duplicadas.'; end if;
 insert into public.raffle_campaigns(title,description,total_numbers,unit_price,selection_mode,draw_method,draw_rules,
   shipping_date,image_url,image_urls,hide_winning_numbers,min_quantity,max_quantity,price_tiers,payment_mode,coin_price,coin_tiers,status,created_by,duplication_key)
 values(left(c.title,152)||' (cópia)',c.description,c.total_numbers,c.unit_price,c.selection_mode,c.draw_method,c.draw_rules,
   null,c.image_url,c.image_urls,c.hide_winning_numbers,c.min_quantity,c.max_quantity,c.price_tiers,c.payment_mode,c.coin_price,c.coin_tiers,'draft',auth.uid(),p_request)
 returning id into destination;
 insert into public.raffle_prizes(campaign_id,title,kind,number,image_urls)
 select destination,title,'main',null,image_urls from public.raffle_prizes where campaign_id=c.id and kind='main';
 insert into public.raffle_events(campaign_id,actor,action)
 values(destination,auth.uid(),'Rascunho duplicado da campanha '||c.id||'. Sem reservas, cotas premiadas, pagamentos ou ganhadores.');
 return destination;
end; $$;
revoke all on function public.duplicate_raffle_campaign_before_buyer_bonus(uuid,uuid) from public,anon,authenticated;
commit;
