# Integrar as rifas do CRM OCDL ao WhatsApp da Evolution

Trabalhe no projeto Os Caras das Legends. Quero acoplar o checkout de rifas ao WhatsApp já conectado na Evolution API, preservando leilões, atendimento, pausas humanas, pagamentos e os fluxos existentes. Implemente e teste em ambiente isolado. Não publique, não aplique migração em produção, não gere Pix real e não envie mensagens a clientes sem autorização explícita. Não abra uma nova sessão de WhatsApp.

## 1. Confira o ambiente antes de editar

- Atualize as referências do GitHub em Nizera/crmleilao e trabalhe em uma branch isolada baseada em origin/codex/rifas-express-evolution (git fetch origin codex/rifas-express-evolution). A implementação está nessa branch, ainda fora da main. Preserve alterações locais. Leia AGENTS.md e o manual do agente disponível no checkout. O worker leilao-whatsapp-docker pode ser um repositório independente.
- Confira src/lib/raffle-whatsapp-worker.mjs, src/lib/raffle-express.mjs, src/app/actions/raffle-express.ts, scripts/raffle-express.test.mjs e supabase/migrations/20261227194456_raffle_express.sql. Se algum deles estiver ausente, confira a branch e a sincronização do GitHub antes de prosseguir. A migração raffle_express versão 20261227194456 já foi aplicada ao Supabase de produção do CRM OCDL. Não a reaplique e não altere o histórico de migrações.
- Confira se o backend do CRM no Muse e o site usam o mesmo projeto Supabase, a mesma versão da fila e o mesmo domínio público. Confira também o ambiente de homologação. Compare só identificadores não secretos. Não copie a base de clientes.
- Localize a versão da Evolution instalada, o adaptador de texto, identificação de instância, autenticação, tratamento de PN/LID, deduplicação, webhook de entrada e regras de atendimento. Verifique o contrato da versão instalada. Reutilize o que já funciona e preserve o webhook e o motor de lances. Não crie uma API pública intermediária.

## 2. Fronteira de confiança e configuração

Execute o consumidor dentro de um processo Node persistente e confiável do backend do próprio CRM, com o cliente Supabase privilegiado já mantido no servidor. O processo chama a Evolution para enviar mensagens. O contêiner Evolution, o agente conversacional, o navegador e workers externos não devem receber acesso privilegiado ao Supabase nem o segredo de assinatura. Se o único processo disponível for o robô externo, mantenha o consumidor em um job privado do CRM. Não exponha as tabelas nem relaxe RLS. Se não existir runtime compartilhado confiável, informe a topologia e o bloqueio antes de passar credenciais ou criar um endpoint.

Configure pelo cofre de segredos do ambiente, sem imprimir valores ou enviar para o Git.

- RAFFLE_EXPRESS_ENABLED controla as vendas assistidas e os links assinados.
- RAFFLE_WHATSAPP_ENABLED controla OTP, consulta sem senha e processamento da fila. Exige também a primeira chave ativa.
- RAFFLE_EXPRESS_SECRET deve conter pelo menos 32 bytes aleatórios codificados em hexadecimal ou base64. Use exatamente o mesmo segredo no servidor do CRM e no job privado do mesmo ambiente. Separe homologação de produção. Não reutilize a chave da Evolution, CRON_SECRET ou chaves Supabase.
- NEXT_PUBLIC_SITE_URL aponta para a origem HTTPS oficial do site em cada ambiente. Não deduza o domínio do Host recebido. O código permite localhost para testes.
- Use a instância e as credenciais existentes da Evolution apenas no adaptador do servidor. Não use NEXT_PUBLIC para segredos.

Somente em banco descartável onde ainda estiver ausente, aplique a migração 20261227194456_raffle_express.sql depois das dependências de rifas, promoções, prazos e bloqueios. Confira se as tabelas raffle_challenges, raffle_express e raffle_messages estão protegidas. Confirme que anon e authenticated não executam as funções internas. Não rode db push ou todas as migrações pendentes contra produção. A liberação global das rifas e o estado da campanha continuam valendo.

## 3. Conecte a saída de mensagens

O módulo src/lib/raffle-whatsapp-worker.mjs exporta processRaffleMessages(db, send) e raffleReply(text). Leia o código antes de ligar ao processo. Não duplique a fila, o OTP ou a lógica de pagamento.

Exemplo do contrato a adaptar aos imports e ao agendador reais

```js
import { processRaffleMessages, raffleReply } from "./src/lib/raffle-whatsapp-worker.mjs";

async function enviarPrivado({ phone, text, event }) {
  // Usar aqui o método de envio privado já existente na versão instalada.
  // phone vem em E.164. Converter somente para o formato exigido pela Evolution.
  // event é a chave de deduplicação interna. Não incluir no texto.
  // Desabilitar prévia de links e reenvio automático em caso de timeout.
  // Resolver a Promise somente com aceite confirmado. Lançar erro em falha.
}

async function executarCiclo(db) {
  return await processRaffleMessages(db, enviarPrivado);
}
```

Substitua o corpo de exemplo por envio real via adaptador existente. Teste primeiro com transporte simulado. Não use uma função vazia que marque mensagens como enviadas. Use um ciclo privado a cada 3 a 5 segundos, sem sobreposição, com timeout por envio, backoff em indisponibilidade e encerramento gracioso. Não inicie intervalos dentro de componentes React, Server Actions ou funções serverless que possam ser congeladas. Evite leituras repetidas de pagamentos e prêmios a cada poucos segundos em cargas maiores, separando a frequência dos avisos se necessário e preservando a prioridade do OTP.

- O worker consome até dez códigos e dez eventos por ciclo. O código tem seis dígitos, vale cinco minutos a partir da solicitação e deve ser digitado apenas no site. O CRM valida a tentativa e o uso único. Nunca pedir ao cliente para responder o código pelo WhatsApp.
- A fila usa reservation, reminder, paid e winner. Apenas reservas expressas com autorização de avisos devem gerar esses eventos. O OTP é solicitado diretamente pelo usuário. O lembrete está programado para três minutos antes do prazo real. O trabalhador revalida estado e destinatário. Respeite bloqueios e revogação de consentimento.
- Preserve exatamente o link /rifas/pagar#... com o fragmento completo, sem encurtador, rastreamento ou prévia. A reserva dura dez minutos. O token permite consultar o resultado por mais trinta minutos, sem liberar Pix após o prazo. Não use a validade do QR Code para prorrogar a reserva.
- A fila reivindica eventos antes do envio. Em timeout ambíguo não faça um segundo envio cego. Registre apenas contadores e estado. Trate result=uncertain e claimed_at antigo sem result como pendências de reconciliação. Não inclua telefone, e-mail, OTP, corpo da mensagem, links, tokens ou payloads do provedor nos logs. Para OTP perdido, o cliente solicita outro código.
- Nenhuma confirmação de pagamento pode vir de texto, imagem, comprovante ou IA. O CRM e o Mercado Pago continuam responsáveis pela liquidação. Não escreva em raffle_orders, raffle_allocations, customers ou tabelas financeiras pelo bot.

## 4. Conecte a entrada de mensagens

No fluxo privado já autenticado, depois de validar o webhook, instância, remetente, deduplicação e pausa humana, trate a intenção de rifas fora de fluxos ativos de lance e cadastro. Ignore grupos, listas, status, eco do próprio número e mensagens de sistema. Não substitua o número do remetente por um telefone digitado no texto.

Passe o texto a raffleReply(text). Quando houver uma resposta, envie-a uma vez ao remetente privado usando o adaptador já existente. Quando vier null, mantenha o fluxo anterior. “Minhas cotas”, “Quais são meus números?” e “Pix da rifa” direcionam à consulta segura /rifas/minhas-cotas. “Rifas disponíveis” direciona a /rifas. Não liste números, nomes, saldos ou histórico diretamente no chat. Não encaminhe códigos ao modelo de IA. Não aceite reservas ou alteração cadastral pelo simples recebimento de um texto.

## 5. Critérios de aceite e entrega

- Execute node --test scripts/raffle-express.test.mjs, typecheck e lint dos arquivos tocados. A suíte completa de rifas tem um teste legado de ranking que depende de 20261122190023_mixed_buyer_bonus_physical_pix.sql, ausente na base Git de referência. Não invente a migração nem a aplique em produção para resolver esse teste.
- Simule número novo, cadastro existente, telefone ambíguo, e-mail divergente, cliente bloqueado, usuário viewer, OTP errado, vencido, substituído, reutilizado e duas confirmações simultâneas. O vínculo deve preservar o customer_id. O e-mail de pagamento não concede acesso ao painel. Ativação posterior de novo cliente pelo convite do CRM.
- Teste a reserva assistida, a compra sem login, o desconto, duas pessoas tentando a mesma cota, link adulterado, expiração, pagamento no sandbox, cancelamento, confirmação duplicada e prêmio cancelado. Confirme que uma mensagem sem autorização não é enviada.
- Simule duas instâncias do consumidor, queda no meio do envio, webhook duplicado, grupo, eco e pausa humana. Confira que uma conversa de leilão continua normalmente. Teste o link com o fragmento no WhatsApp e o retorno do Pix apenas em homologação autorizada.
- Entregue os arquivos alterados, versão da Evolution, como iniciar e monitorar o job, nomes das variáveis sem seus valores, resultados dos testes, limitações e ordem de ativação. Deixe as flags de produção desligadas. Para interromper a automação, desligue RAFFLE_WHATSAPP_ENABLED no site e no job. Preserve RAFFLE_EXPRESS_ENABLED e o segredo enquanto houver links ativos, acompanhe os pagamentos pendentes e não apague o histórico.
