-- Executar DEPOIS do deploy da rota /api/cron/envelope-expiration.
-- Reaproveita o segredo do Vault ja usado pelas outras expiracoes:
-- Nome: ocdl_raffle_cron_secret (mesmo CRON_SECRET da Vercel).
-- Agenda verificacao por minuto; so chama o servidor se houver Pix de
-- pacotinho vencido (10 minutos) ou com frete ja coberto por credito
-- adiado disponivel. Pode ser executado novamente para atualizar o job.
begin;
do $setup$
begin
 if not exists(select 1 from pg_extension where extname='pg_cron') or not exists(select 1 from pg_extension where extname='pg_net') then
  raise exception 'Habilite pg_cron e pg_net no Supabase antes de agendar.';
 end if;
 if not exists(select 1 from vault.decrypted_secrets where name='ocdl_raffle_cron_secret' and length(decrypted_secret)>20) then
  raise exception 'Cadastre no Vault o segredo ocdl_raffle_cron_secret com o CRON_SECRET da Vercel.';
 end if;
end;
$setup$;
select cron.schedule('ocdl-envelope-expiration','* * * * *', $job$
 select net.http_get(
  url := 'https://www.oscarasdaslegends.com.br/api/cron/envelope-expiration',
  headers := jsonb_build_object(
   'x-envelope-cron-time',floor(extract(epoch from now()))::bigint::text,
   'Authorization','Bearer '||encode(extensions.hmac(
    'envelope-expiration:'||floor(extract(epoch from now()))::bigint::text,
    (select decrypted_secret from vault.decrypted_secrets where name='ocdl_raffle_cron_secret' limit 1),
    'sha256'),'hex')),
  timeout_milliseconds := 55000
 ) where exists(
   select 1 from public.envelope_orders o
    where o.status in ('creating','pending')
      and (o.reservation_expires_at<=now()
           or ((o.kind='freight' or o.freight_cents>0)
               and o.shipping_date is not null
               and public.envelope_deferred_freight_credit(o.customer_id,o.shipping_date)))
 );
$job$);
commit;
