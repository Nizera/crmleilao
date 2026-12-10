-- O scheduler disparava a cada minuto por lotes vencidos de cliente
-- warning_exempt, que claim/notify/expire ignoram de propósito: trabalho
-- zero, mas a função estourava 60s com a camada HTTP do Supabase saturada
-- e derrubava o painel junto. Excluir isentos da condição do disparo.
-- Idempotente e tolerante a ambiente sem pg_cron (testes locais).
begin;
do $scheduler$
declare job record; patched text;
begin
 if to_regclass('cron.job') is not null
    and exists(select 1 from information_schema.columns
               where table_schema='public' and table_name='customers' and column_name='warning_exempt') then
  for job in select jobid,command from cron.job where jobname='ocdl-auction-payment-deadlines' loop
   if position('warning_exempt' in job.command)=0 then
    patched:=replace(job.command,
     'where status=''pending_payment'' and arremate_value>0',
     'where status=''pending_payment'' and arremate_value>0 and not exists(select 1 from public.customers cu where cu.id=lots.customer_id and cu.warning_exempt)');
    if patched<>job.command then
     perform cron.alter_job(job.jobid,command:=patched);
    end if;
   end if;
  end loop;
 end if;
end;$scheduler$;
commit;
