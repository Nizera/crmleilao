begin;
create or replace function public.agent_service_report(p_customer uuid,p_topic text,p_from date default null,p_to date default null,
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
   'refunded',null,'refundTrackingAvailable',false)into report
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

commit;
