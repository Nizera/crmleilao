-- get_store_freight_quote nasceu STABLE na migration 0041, quando a cotacao
-- era somente leitura. Desde o frete unificado (20261208120000),
-- store_freight_quote_for -> freight_unified_quote -> freight_obligation_sync
-- escreve em shipment_freight_obligations. Com o wrapper STABLE, o PostgREST
-- executa a RPC em transacao read-only e a conferencia de frete da loja
-- falha com 25006 (cannot execute UPDATE in a read-only transaction),
-- travando o carrinho em "Confira o frete" sem gerar Pix.
-- Mesmo padrao ja corrigido em envelope_shipping_queue_states (PR #42).
alter function public.get_store_freight_quote() volatile;
