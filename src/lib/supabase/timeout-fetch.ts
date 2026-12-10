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

/** Teto do corpo de erro HTML (ex.: página 521/525 da Cloudflare). */
export const SUPABASE_ERROR_BODY_MAX_CHARS = 500;

export function truncateErrorBody(body: string): string {
  return body.length <= SUPABASE_ERROR_BODY_MAX_CHARS
    ? body
    : `${body.slice(0, SUPABASE_ERROR_BODY_MAX_CHARS)}… [truncado]`;
}

export async function supabaseTimeoutFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const timeout = AbortSignal.timeout(SUPABASE_FETCH_TIMEOUT_MS);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  const response = await fetch(input, { ...init, signal });
  // Erro com corpo HTML é página de proxy (Cloudflare 521/525 quando o
  // Supabase está fora): o SDK joga o HTML inteiro na mensagem de erro e
  // ele vai parar no log. Truncar aqui, no ponto central de todas as
  // chamadas Supabase, mantém status/headers e só encurta o corpo.
  // Resposta ok ou JSON passa intacta, sem ler o corpo.
  if (response.ok || !(response.headers.get("content-type") ?? "").includes("text/html")) {
    return response;
  }
  const body = await response.text().catch(() => "");
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(truncateErrorBody(body), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
