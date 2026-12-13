/**
 * Funções do relatório de separação (movimentar, estornar movimento,
 * adiar/antecipar item) são exclusivas de Hellen e Daniel.
 * A tela de Relatórios continua visível para toda a equipe admin;
 * só as ações de escrita são restritas a estas contas:
 * - admin@legends.com (conta compartilhada usada pela Hellen)
 * - daniel.admin@oscarasdaslegends.com.br (Daniel)
 * - hellen.admin@oscarasdaslegends.com.br (login próprio da Hellen)
 */
const REPORT_FUNCTION_EMAILS = new Set([
  "admin@legends.com",
  "daniel.admin@oscarasdaslegends.com.br",
  "hellen.admin@oscarasdaslegends.com.br",
]);

export function canUseReportFunctions(email: string | null | undefined): boolean {
  return Boolean(email && REPORT_FUNCTION_EMAILS.has(email.trim().toLowerCase()));
}

export const REPORT_FUNCTIONS_DENIED =
  "As funções do relatório (movimentar, estornar e alterar envio) são exclusivas de Hellen e Daniel.";
