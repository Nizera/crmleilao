-- Aviso de envio ao cliente: estado persistido por envio.
-- Antes o clique em "Enviar ao cliente" só gravava em message_log
-- (customer_id + kind), sem vínculo com o envio, e a tela nunca lia o
-- registro — o botão nunca mostrava que já tinha enviado.
alter table public.shipments
  add column if not exists notice_sent_at timestamptz;

comment on column public.shipments.notice_sent_at is
  'Quando o aviso de envio foi levado ao WhatsApp do cliente (botão Enviar ao cliente).';

-- Backfill dos avisos já registrados: casa cliente + código de rastreio
-- presente no texto da mensagem registrada.
update public.shipments s
set notice_sent_at = m.ultimo
from (
  select s2.id as shipment_id, max(m2.created_at) as ultimo
  from public.message_log m2
  join public.shipments s2
    on s2.customer_id = m2.customer_id
   and s2.tracking_code is not null
   and position(s2.tracking_code in m2.text_body) > 0
  where m2.kind = 'shipping_notice'
  group by s2.id
) m
where s.id = m.shipment_id
  and s.notice_sent_at is null;
