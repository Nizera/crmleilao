begin;
alter table public.raffle_buyer_bonus drop constraint raffle_buyer_bonus_delivery_kind_check;
alter table public.raffle_buyer_bonus add constraint raffle_buyer_bonus_delivery_kind_check check(delivery_kind in('physical','pix','voucher','physical_pix'));
alter table public.raffle_buyer_results add column pix_paid_at timestamptz,add column pix_payment_note text;
alter table public.raffle_buyer_results add constraint buyer_mixed_pix_amount check(delivery_kind<>'physical_pix' or (amount is not null and amount>0 and amount<=100000));
CREATE OR REPLACE FUNCTION public.set_raffle_buyer_bonus(p_campaign uuid, p_title text, p_kind text, p_amount numeric, p_expected integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c public.raffle_campaigns%rowtype; b public.raffle_buyer_bonus%rowtype;
begin
 if public.has_staff_write() is not true or auth.uid() is null then raise exception 'Acesso negado.' using errcode='42501';end if;
 select * into c from public.raffle_campaigns where id=p_campaign for update;
 if not found or c.archived_at is not null or c.status not in ('draft','paused','open') then raise exception 'O bônus só pode ser editado antes do encerramento da campanha.';end if;
 if exists(select 1 from public.raffle_buyer_results where campaign_id=c.id) then raise exception 'O bônus já foi apurado. O prêmio conquistado não pode ser alterado.';end if;
 select * into b from public.raffle_buyer_bonus where campaign_id=c.id;
 if coalesce(b.version,0) is distinct from p_expected then raise exception 'O bônus mudou. Atualize a página.';end if;
 if length(btrim(coalesce(p_title,''))) not between 3 and 120 or p_kind is null or p_kind not in ('physical','pix','voucher','physical_pix')
  or (p_kind<>'physical' and (p_amount is null or p_amount<=0 or p_amount>100000)) then raise exception 'Confira o prêmio e o valor.';end if;
 insert into public.raffle_buyer_bonus(campaign_id,title,delivery_kind,amount) values(c.id,btrim(p_title),p_kind,case when p_kind='physical' then null else round(p_amount,2) end)
 on conflict(campaign_id) do update set title=excluded.title,delivery_kind=excluded.delivery_kind,amount=excluded.amount,version=raffle_buyer_bonus.version+1;
 insert into public.raffle_events(campaign_id,actor,action) values(c.id,auth.uid(),
  'Bônus de maior comprador atualizado. Antes: '||coalesce(jsonb_build_object('title',b.title,'kind',b.delivery_kind,'amount',b.amount,'version',b.version)::text,'null')||
  '. Depois: '||jsonb_build_object('title',btrim(p_title),'kind',p_kind,'amount',case when p_kind='physical' then null else round(p_amount,2) end,'version',coalesce(b.version,0)+1)::text||
  '. Reservas e pagamentos preservados; apuração no encerramento.');
end;$function$
;
CREATE OR REPLACE FUNCTION public.finalize_raffle_buyer_bonus(p_campaign uuid, p_historical_fulfilled boolean DEFAULT false, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c public.raffle_campaigns%rowtype;b public.raffle_buyer_bonus%rowtype;w record;ties integer;pid uuid;oid uuid;num integer;snap jsonb;
begin
 select * into c from public.raffle_campaigns where id=p_campaign for update;
 select * into b from public.raffle_buyer_bonus where campaign_id=p_campaign;
 if b.campaign_id is null then return;end if;
 if c.status<>'closed' then raise exception 'Encerre a campanha antes de apurar o bônus.';end if;
 if exists(select 1 from public.raffle_buyer_results where campaign_id=c.id) then return;end if;
 if exists(select 1 from public.raffle_orders where campaign_id=c.id and status in ('creating','pending','review')) then raise exception 'Resolva as reservas pendentes antes de apurar o maior comprador.';end if;
 select * into w from public.raffle_buyer_totals(c.id) order by quantity desc,reached_at asc nulls last,customer_id limit 1;
 if not found then raise exception 'Não há compras pagas para apurar o bônus.';end if;
 if exists(select 1 from public.raffle_buyer_totals(c.id) where quantity=w.quantity and missing_time) then raise exception 'Confira as datas de confirmação de pagamento antes de apurar o maior comprador.';end if;
 select count(*) into ties from public.raffle_buyer_totals(c.id) where quantity=w.quantity and reached_at=w.reached_at;
 if ties>1 then raise exception 'Empate exato no maior comprador. Confira o regulamento antes de encerrar.';end if;
 select jsonb_agg(jsonb_build_object('order',id,'quantity',cardinality(numbers),'paid_at',paid_at,'amount',amount) order by paid_at,id)
 into snap from public.raffle_orders where campaign_id=c.id and customer_id=w.customer_id and status='paid';
 if b.delivery_kind in('physical','physical_pix') and not p_historical_fulfilled then
  insert into public.raffle_prizes(campaign_id,title,kind) values(c.id,left('Maior comprador · '||b.title,160),'buyer') returning id into pid;
  select id,numbers[1] into oid,num from public.raffle_orders where campaign_id=c.id and customer_id=w.customer_id and status='paid' order by paid_at desc,id limit 1;
  perform public.materialize_raffle_award(pid,oid,num,'Maior comprador: '||w.quantity||' cotas pagas; total atingido em '||w.reached_at,null);
  update public.logistics_pending set reason='Maior comprador da rifa: '||c.title||' · '||w.quantity||' cotas pagas' where id=(select logistics_id from public.raffle_awards where prize_id=pid);
 end if;
 insert into public.raffle_buyer_results(campaign_id,customer_id,quantity,reached_at,title,delivery_kind,amount,prize_id,snapshot,status,fulfilled_at,fulfilled_by,fulfillment_note,pix_paid_at,pix_payment_note)
 values(c.id,w.customer_id,w.quantity,w.reached_at,b.title,b.delivery_kind,b.amount,pid,snap,case when p_historical_fulfilled then 'fulfilled' else 'pending' end,
 case when p_historical_fulfilled then now() end,case when p_historical_fulfilled then auth.uid() end,p_note,case when p_historical_fulfilled and b.delivery_kind='physical_pix' then now() end,case when p_historical_fulfilled and b.delivery_kind='physical_pix' then p_note end);
 insert into public.raffle_events(campaign_id,actor,action) values(c.id,auth.uid(),'Maior comprador apurado: '||w.customer_id||' · '||w.quantity||' cotas; bônus '||b.title||case when p_historical_fulfilled then ' · Entrega anterior conferida: '||p_note else ' · Pendente de entrega/pagamento' end);
end;$function$
;
CREATE OR REPLACE FUNCTION public.complete_buyer_bonus_delivery()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if new.status='delivered' and old.status is distinct from 'delivered' then
  update public.raffle_buyer_results r set status='fulfilled',fulfilled_at=now(),fulfilled_by=auth.uid(),fulfillment_note='Entrega confirmada pelo acompanhamento do envio.'
  from public.raffle_awards a join public.logistics_pending l on l.id=a.logistics_id
  where r.prize_id=a.prize_id and l.shipment_id=new.id and r.status='pending' and (r.delivery_kind='physical' or (r.delivery_kind='physical_pix' and r.pix_paid_at is not null));
 end if;
 return new;
end;$function$
;
CREATE OR REPLACE FUNCTION public.get_my_raffle_buyer_bonuses()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(jsonb_build_object('campaign_id',r.campaign_id,'campaign_title',c.title,'title',r.title,'delivery_kind',r.delivery_kind,'amount',r.amount,'quantity',r.quantity,'status',r.status,'fulfilled_at',r.fulfilled_at,'pix_paid_at',r.pix_paid_at,'has_logistics',r.prize_id is not null,'voucher_issued',v.id is not null,'voucher_available',v.remaining) order by r.created_at desc),'[]'::jsonb)
 from public.raffle_buyer_results r join public.raffle_campaigns c on c.id=r.campaign_id left join public.auction_vouchers v on v.campaign_id=r.campaign_id
 where auth.uid() is not null and r.customer_id=public.current_customer_id();
$function$
;
CREATE OR REPLACE FUNCTION public.fulfill_raffle_buyer_bonus(p_campaign uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.raffle_buyer_results%rowtype;
begin
 if public.has_staff_write() is not true or auth.uid() is null then raise exception 'Acesso negado.' using errcode='42501';end if;
 perform 1 from public.raffle_campaigns where id=p_campaign for update;
 select * into r from public.raffle_buyer_results where campaign_id=p_campaign for update;
 if not found or r.status<>'pending' or r.delivery_kind='physical' then raise exception 'Bônus indisponível. Produtos físicos seguem o fluxo de envio.';end if;
 if length(btrim(coalesce(p_note,''))) not between 10 and 500 then raise exception 'Informe a referência do pagamento ou voucher (10 a 500 caracteres).';end if;
 if r.delivery_kind='physical_pix' then
  if r.pix_paid_at is not null then raise exception 'O Pix deste bônus já foi confirmado.';end if;
  if r.amount is null or r.amount<=0 then raise exception 'Valor do Pix inválido.';end if;
  update public.raffle_buyer_results set pix_paid_at=now(),pix_payment_note=btrim(p_note) where campaign_id=p_campaign;
  if exists(select 1 from public.raffle_awards a join public.logistics_pending l on l.id=a.logistics_id join public.shipments s on s.id=l.shipment_id where a.prize_id=r.prize_id and s.status='delivered') then
   update public.raffle_buyer_results set status='fulfilled',fulfilled_at=now(),fulfilled_by=auth.uid(),fulfillment_note='Produto entregue e Pix confirmado: '||btrim(p_note) where campaign_id=p_campaign;
  end if;
  insert into public.raffle_events(campaign_id,actor,action) values(p_campaign,auth.uid(),'Pix adicional do maior comprador confirmado: R$ '||r.amount||' · '||btrim(p_note));
  return;
 end if;
 update public.raffle_buyer_results set status='fulfilled',fulfilled_at=now(),fulfilled_by=auth.uid(),fulfillment_note=btrim(p_note) where campaign_id=p_campaign;
 insert into public.raffle_events(campaign_id,actor,action) values(p_campaign,auth.uid(),'Bônus do maior comprador cumprido: '||btrim(p_note));
end;$function$
;
commit;
