# Validação de pagamento antes da abertura

04/12/2026. Escopo: abertura real de pacotinhos, confirmação de Pix e isolamento entre clientes. Não é teste de invasão integral da plataforma.

## Conclusão

Não foi identificado caminho pelo qual um cliente consiga abrir um pacote real sem pagamento aprovado nos caminhos examinados. A autorização é aplicada no servidor e no banco, independentemente do estado exibido pelo navegador.

## Verificações

- A função de abertura implantada consulta a unidade pelo identificador e pelo cliente e exige `envelope_orders.status='paid'` antes de gerar qualquer prêmio. A abertura em lote usa essa mesma função e é transacional.
- A consulta de pagamento obtém o pedido do Mercado Pago e valida referência e valor. O webhook exige token e assinatura e consulta novamente o provedor; não considera o corpo recebido como confirmação financeira.
- Em produção, `anon` e `authenticated` não podem executar as funções de abertura, abertura em lote ou liquidação; tampouco atualizar pedidos ou inserir unidades. As políticas de leitura isolam o próprio cliente ou administradores. As funções privilegiadas são acessadas pelo servidor.
- A simulação na rota do cliente depende de `NODE_ENV !== 'production'`. Solicitar `modo=teste` em produção não libera compras gratuitas. Simulações visuais não criam unidades ou prêmios reais.
- A consulta somente de leitura ao banco de produção retornou zero aberturas sem registro de pagamento e zero aberturas anteriores à confirmação.

## Testes executados

```powershell
node --test scripts/envelope-commerce.test.mjs scripts/envelope-payment.test.mjs scripts/envelope-payment-auth.test.mjs scripts/envelope-free-pilot.test.mjs
```

Resultado: 13 testes passaram, zero falhas. As múltiplas negativas de abertura estão contidas no teste transacional de integração. `git diff --check` também passou.

O teste de integração usa PostgreSQL local via PGlite e migrações do projeto. O novo SQL testa abertura individual e em lote nos estados `creating`, `pending`, `failed`, `cancelled`, `expired`, `review` e `refunded`, inclusive criando artificialmente uma unidade sem pagamento como fixture privilegiada. Cada negativa exige a mensagem do bloqueio esperado, evitando aceitar erros alheios como sucesso do teste.

Também testa valor insuficiente, identificador divergente no provedor, repetição de confirmação, tentativa de abrir pacote de outro cliente, lote misturando unidade paga e não paga, ausência de gravação parcial, repetição de abertura sem prêmio duplicado e bloqueio após estorno. Os demais testes cobrem sessão, acesso, UUID, referência e indisponibilidade da simulação gratuita em produção.

As tentativas de abertura e de confirmação artificial foram feitas somente no banco local, com rollback. Em produção foram realizadas somente leituras de metadados, definições e contagens agregadas. Não foram feitas cobranças nem alteração de pedidos reais.

## Limites

O teste não comprova ausência de toda vulnerabilidade possível. Não foram exercitados ataques HTTP contra produção nem auditados todos os módulos e contas administrativas. As verificações cobrem o fluxo de autorização e pagamento descrito acima. Credenciais administrativas ou de servidor não fazem parte do modelo de um cliente comum.
