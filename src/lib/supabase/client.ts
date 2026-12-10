import { createBrowserClient } from "@supabase/ssr";
import { supabasePublishableKey, supabaseUrl } from "./env";
import { supabaseTimeoutFetch } from "./timeout-fetch";

function createBrowser() {
  // global.fetch com teto: chamada pendurada aborta em vez de travar a tela.
  // autoRefresh segue o padrão ligado (não desligar).
  return createBrowserClient(supabaseUrl(), supabasePublishableKey(), {
    global: { fetch: supabaseTimeoutFetch },
  });
}

let browserClient: ReturnType<typeof createBrowser> | undefined;

export function createClient() {
  // Singleton de módulo: uma instância só (um timer de autoRefresh, uma
  // conexão) em vez de uma por chamada.
  browserClient ??= createBrowser();
  return browserClient;
}
