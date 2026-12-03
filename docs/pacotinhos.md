# Pacotinhos

## Acesso

- Administração: `/admin/pacotinhos` (resumo, compras, figurinhas e configurações).
- Cliente: `/painel/envelopes`.
- Simulação gratuita, somente em desenvolvimento: `/painel/envelopes?modo=teste`.

As migrations criam o módulo com vendas desativadas. O proprietário pode habilitar as vendas nas configurações. Pacotes já pagos continuam disponíveis mesmo com novas vendas pausadas. A simulação usa apenas o navegador e nunca é convertida em compra real.

## Compra e abertura

O servidor registra preço, jogadores, probabilidades, imagem e taxa na compra. O Pix usa a referência imutável do pedido como chave idempotente. Somente a confirmação autenticada do Mercado Pago libera as unidades; repetição de webhook não libera outras unidades.

A abertura usa números criptográficos no servidor. Uma transação trava o cliente, a unidade e o pedido; salva a figurinha e cria seu registro em `logistics_pending`. Repetir a abertura recupera o mesmo resultado. O cliente não pode chamar diretamente o sorteio no banco.

## Frete e logística

O frete adicional é R$ 20 quando só há pacotinhos para enviar. Lotes do leilão ou prêmios de rifa elegíveis para o mesmo envio dispensam essa nova cobrança. Itens cancelados ou vinculados a outra etiqueta não criam isenção. Pagamento de frete existente é aproveitado antes de gerar outra cobrança.

Figurinhas abertas entram nos relatórios, com valor declarado igual ao valor pago por unidade de pacote, antes da taxa de pagamento. A etiqueta congela o conteúdo e os valores. Emitir etiqueta não registra separação física; a equipe pode colocar o item na caixa depois. Cancelar etiqueta libera os vínculos e permite reaproveitar frete, preservando estornos e histórico.

Estorno ou revisão impede novas aberturas e bloqueia o envio. Item estornado sem etiqueta sai da fila; se houver etiqueta ativa, ela deve ser conferida/cancelada antes de prosseguir. Não há estorno automático de dinheiro nem edição manual do resultado sorteado.

## Faturamento

A compra é a única origem de receita. Revelar ou separar uma figurinha não gera nova receita. O dashboard desconta a taxa gravada no pedido, estornos e valores retidos em análise. O frete líquido aparece separado. A taxa inicial é 1% e deve corresponder ao contrato do provedor; não é uma consulta automática às tarifas reais do Mercado Pago.

## Verificações

`node --test scripts/envelope-commerce.test.mjs scripts/envelope-payment.test.mjs scripts/envelope-demo.test.mjs`

Os testes SQL em `scripts/envelope-*-db.test.sql` usam transações com rollback, incluindo compra, abertura, frete, rifa no mesmo pacote, lote zerado, etiqueta, separação e estorno. Não pagam Pix nem emitem etiquetas na transportadora.

O webhook existente reconhece referências `pack_`. A reconciliação dos pacotinhos também integra o cron já existente de reconciliação da loja; o administrador e o cliente podem consultar pagamentos manualmente.


## Piloto com acesso restrito

`envelope_settings.pilot_only=true` restringe a página, as ações e os RPCs de compra e abertura aos cadastros existentes em `envelope_pilot_customers`. A lista fica no banco, sem acesso direto de clientes e sem identificadores pessoais no repositório. As vendas gerais permanecem desativadas (`enabled=false`); contas autorizadas podem comprar durante o piloto. O botão de vendas do admin não remove a restrição.

O acesso antecipado usa Pix real, mantém faturamento e logística reais e não concede pacotes gratuitos. Nenhum pagamento é simulado em produção. Os testes automatizados usam banco isolado e rollback.

Para um lançamento público posterior, o proprietário deve solicitar `pilot_only=false` e `enabled=true`. Para pausar apenas novas vendas após o lançamento, use `enabled=false`; pacotes pagos continuam disponíveis. A lista de participantes é administrada separadamente, no servidor.
