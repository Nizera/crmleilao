/**
 * Teto por chamada HTTP ao Supabase (Auth/PostgREST).
 *
 * Sem isso, com a camada HTTP do Supabase saturada, cada página do painel
 * pendurava a função até o limite de 300s da Vercel (alerta de duração
 * 24x em 09/12). Com o teto, a chamada aborta em 12s e a tela cai no
 * error boundary rápido em vez de queimar duração e travar o cliente.
 * Sinal do chamador (ex.: orçamento do cron) continua valendo: aborta no
 * que vencer primeiro.
 */
export const SUPABASE_FETCH_TIMEOUT_MS = 12000;

export function supabaseTimeoutFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const timeout = AbortSignal.timeout(SUPABASE_FETCH_TIMEOUT_MS);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  return fetch(input, { ...init, signal });
}
