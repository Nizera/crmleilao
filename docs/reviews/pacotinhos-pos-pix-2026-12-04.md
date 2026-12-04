# Revisão final dos pacotinhos — fluxo pós-Pix

Data: 04/12/2026, horário de São Paulo.

## Parecer

Revisão de segurança e regressão do diff `8471a2e..7a25081` e dos ajustes seguintes, restrita ao fluxo pós-Pix e às duas migrações relacionadas. Estratégia cirúrgica para um projeto com 404 arquivos TypeScript/TSX. Não é uma auditoria integral da plataforma.

| Severidade | Encontrados | Pendentes |
| --- | ---: | ---: |
| Crítica | 0 | 0 |
| Alta | 0 | 0 |
| Média | 1 | 0 |
| Baixa | 2 | 0 |

Recomendação condicional: as verificações automatizadas e a compilação de prévia na Vercel passaram. A validação visual e de interação em navegador real ainda precisa de confirmação. Não houve publicação em produção nesta revisão.

## Escopo e histórico

Os 12 arquivos da proposta original foram analisados, incluindo testes, apresentação, hook de recuperação e migrações. A consulta ao histórico e `git blame` mostrou que o polling anterior nasceu em `1c568ce6` e recebeu proteção contra concorrência/limite de consultas em `3693e297`. A revisão manteve os limites, a deduplicação e as verificações de autenticação e propriedade do pedido.

Dependências diretamente examinadas: Server Actions dos pacotinhos, serviço de consultas/pagamentos, limites de consultas, componentes de abertura, expiração de Pix e estilos compartilhados. Autenticação geral, toda a infraestrutura e o provedor bancário não foram auditados integralmente.

Alcance dos símbolos no código-fonte: `useEnvelopePayment` e `EnvelopePaymentView` possuem um consumidor cada, no painel de pacotinhos. `EnvelopeStack` tem dois consumidores, no painel real e na simulação de desenvolvimento. `getEnvelopePaymentAction` tem um consumidor atual, o hook. `settleEnvelopePayment` atende o webhook e a sincronização interna. A alteração SQL de arquivamento modifica somente o caminho em que a referência do pedido já não existe e há uma auditoria de remoção correspondente.

## Achados corrigidos

### R1 — Média — consulta atrasada após fechar o pagamento

Local: `src/components/client/use-envelope-payment.ts:35`, `closePayment`.

Antes do ajuste, fechar o modal mantinha válida uma consulta iniciada anteriormente. Ao retornar aprovada, ela ainda podia carregar e substituir o estado do inventário durante ações posteriores do cliente. É uma falha de concorrência da interface; não foi demonstrada criação de prêmio duplicado no servidor.

Reprodução: iniciar consulta, fechar o pagamento e depois resolver a resposta como paga. O teste novo falhou antes da correção, com uma atualização de inventário inesperada (`1 !== 0`).

Correção: o fechamento invalida a geração da consulta e limpa o estado de carregamento. A compra pendente permanece recuperável. O teste passou depois da alteração. Alcance direto: um painel.

### R2 — Baixa — foco e anúncio da confirmação

Local: `src/components/client/envelope-payment-view.tsx:22`; `src/components/client/envelope-client.css:312`.

O conteúdo trocava de QR para confirmação sem direcionar o foco à nova mensagem. A confirmação agora recebe foco programático, sem abrir teclado no celular. Os controles novos possuem indicação de foco visível e ícones decorativos ocultos da árvore de acessibilidade. O comportamento efetivo do foco no navegador ainda requer teste visual/interativo.

### R3 — Baixa — movimento reduzido e cópia sem Clipboard API

Local: `src/components/client/envelope-client.css:315`; botão de copiar em `envelope-payment-view.tsx`.

O indicador de consulta agora respeita movimento reduzido. A cópia trata também a indisponibilidade da API, mostrando a alternativa de selecionar o código. O campo do Pix desativa a correção ortográfica.

## Análise adversarial e privacidade

Modelo: cliente autenticado alterando o identificador salvo no navegador para o de outro cliente, conta sem acesso tentando consultar pagamentos e visitante sem autenticação.

O estado local contém apenas identificador e preferência de fechamento. Ele não aprova pagamentos. A ação obtém o cliente da sessão, verifica acesso, valida UUID e consulta por `id` e `customer_id` antes de chamar o provedor. Os três testes de autorização executam a ação e o serviço reais, com fronteiras externas simuladas. Identificador de outro cliente, conta restrita, ausência de sessão e identificador inválido foram recusados antes de alcançar o provedor.

Não foram adicionados HTML arbitrário, execução dinâmica no produto, chaves de servidor no cliente, novas dependências ou mudanças nas probabilidades.

Consulta somente de leitura no projeto de produção confirmou RLS ativo em `envelope_orders`, `envelope_units` e `envelope_events`. As funções de liquidação e sorteio continuam sem permissão de execução para `anon` e `authenticated`; `service_role` conserva acesso. Nenhuma escrita em produção ou pagamento real foi realizado nesta revisão.

## Evidências de testes

Comando executado:

```powershell
node --test scripts/envelope-payment-recovery.test.mjs scripts/envelope-payment-view.test.mjs scripts/envelope-payment-auth.test.mjs scripts/envelope-payment.test.mjs scripts/envelope-free-pilot.test.mjs scripts/envelope-stack.test.mjs scripts/envelope-history.test.mjs scripts/envelope-production-copy.test.mjs
```

Resultado: 32 testes passaram, zero falhas. Cobrem recuperação após reload, retorno ao navegador, suspensão em segundo plano, consultas simultâneas, limite de tentativas, armazenamento indisponível, resposta de compra anterior, resposta após fechar, erro de rede, falha ao carregar inventário, QR expirado, confirmação de frete e seleção apenas dos pacotes da compra confirmada. Os testes de fluxo usam uma simulação de hooks/eventos e os de apresentação usam SSR; não substituem React hidratado e banco real em dispositivo.

`node node_modules/typescript/bin/tsc --noEmit` passou. ESLint dos cinco arquivos de produto afetados passou. `git diff --check` passou. O teste de regressão R1 foi observado falhar antes da correção e passar após ela.

A Vercel confirmou `success` para o commit de produto revisado `d5ce5bfcaa787ae47b96b5d93ee0991848f1f906`, na implantação de prévia `G6zuXL99brU5y4cb2sPn2PqKvhFU`. Essa confirmação resolve a pendência de compilação do código revisado. Não significa que o fluxo foi publicado para os clientes.

## Limitações e próximos critérios de liberação

- `npm run build` executou as verificações iniciais, mas Turbopack recusou o `node_modules` compartilhado fora da raiz do worktree. A alternativa `next build --webpack` permaneceu na compilação sem concluir e foi interrompida. Não se afirma sucesso de build local. O Next instalado compartilhado é 16.4.6; o pacote do projeto declara 16.4.5.
- Tentativa de inspeção visual com Chrome headless já instalado falhou no carregamento do renderer neste ambiente. Nenhuma captura foi validada. Não se afirma cobertura de viewport, teclado ou foco em browser real. Não foram instalados Playwright ou pacotes de análise bloqueados pela configuração local.
- A compilação foi confirmada na prévia da Vercel. Validar o modal em celular e desktop, incluindo retorno do banco, Tab/Escape e movimento reduzido, antes de considerar a validação visual concluída.
- Não foram realizados testes de invasão contra produção, novas cobranças nem alterações no provedor de pagamento.
