import "server-only";
import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  summarizeRaffleCampaigns,
  type RaffleSummary,
  type RaffleSummaryOrder,
} from "@/lib/raffle-presentation";

type RafflePresentation = {
  orders: RaffleSummaryOrder[];
  summaries: Record<string, RaffleSummary>;
  complete: boolean;
};

async function scanRaffleOrders(campaignIds?: string[]): Promise<RafflePresentation> {
  const db = createAdminClient();
  const orders: RaffleSummaryOrder[] = [];
  let complete = true;
  const fetchPage = async (page: number) => {
    let query = db.from("raffle_orders").select("campaign_id,status,amount,coin_amount,coin_refunded_at,numbers,created_at,paid_at").order("created_at", { ascending: false }).order("id");
    if (campaignIds) query = query.in("campaign_id", campaignIds);
    const { data, error } = await query.range(page * 1000, page * 1000 + 999);
    if (error) throw new Error("Não foi possível carregar os indicadores das rifas.");
    return (data ?? []) as RaffleSummaryOrder[];
  };
  const first = await fetchPage(0);
  orders.push(...first);
  if (first.length === 1000) {
    // Paginas restantes (e a sonda de truncamento) em paralelo.
    const rest = await Promise.all([1, 2, 3, 4, 5].map(fetchPage));
    for (let page = 1; page <= 5; page++) {
      const data = rest[page - 1];
      if (page === 5) { if (data.length) complete = false; break; }
      orders.push(...data);
      if (data.length < 1000) break;
    }
  }
  const ids = campaignIds ?? [...new Set(orders.map(o => o.campaign_id))].slice(0, 100);
  let prizes: { campaign_id: string; kind: string }[] = [];
  if (ids.length) {
    const { data, error, count } = await db.from("raffle_prizes").select("campaign_id,kind", { count: "exact" }).in("campaign_id", ids).eq("kind", "instant").limit(1000);
    if (error) throw new Error("Não foi possível conferir as cotas premiadas.");
    prizes = data ?? [];
    if ((count ?? 0) > 1000) complete = false;
  }
  return { orders, summaries: summarizeRaffleCampaigns(orders, prizes), complete };
}

/**
 * Pedidos crus para a visão geral (gráfico por período). Chamado apenas
 * depois do guard da página; retorna somente contagens/valores agregáveis,
 * nunca cotas de compradores identificados.
 */
export async function readRafflePresentation(campaignIds?: string[]): Promise<RafflePresentation> {
  if (campaignIds && !campaignIds.length) return { orders: [], summaries: {}, complete: true };
  if (campaignIds && campaignIds.length > 100) throw new Error("Limite de campanhas por consulta.");
  return scanRaffleOrders(campaignIds);
}

type SummaryRow = {
  campaign_id: string;
  paid: number | string;
  reserved: number | string;
  received: number | string;
  instant_prizes: number | string;
};

async function loadRaffleSummaries(idsKey: string): Promise<RafflePresentation> {
  const campaignIds = idsKey.split(",").filter(Boolean);
  const db = createAdminClient();
  const { data, error } = await db.rpc("raffle_campaign_summaries", {
    p_campaigns: campaignIds,
  });
  if (!error && Array.isArray(data)) {
    const summaries: Record<string, RaffleSummary> = {};
    for (const row of data as SummaryRow[]) {
      summaries[row.campaign_id] = {
        paid: Number(row.paid) || 0,
        reserved: Number(row.reserved) || 0,
        received: Math.round((Number(row.received) || 0) * 100) / 100,
        instantPrizes: Number(row.instant_prizes) || 0,
      };
    }
    return { orders: [], summaries, complete: true };
  }
  // Migration 20261207193000 ainda não aplicada: mantém o comportamento
  // anterior (varredura limitada), mas atrás do cache curto abaixo.
  return scanRaffleOrders(campaignIds);
}

const cachedRaffleSummaries = unstable_cache(loadRaffleSummaries, ["raffle-summaries-v1"], {
  revalidate: 60,
});

/**
 * Só os indicadores por campanha (listagens admin/cliente), agregados no
 * banco quando a migration está aplicada e com cache de 60s nos dois casos.
 * Indicadores são públicos entre campanhas (sem dado de comprador), então o
 * cache compartilhado não vaza informação entre clientes.
 */
export async function readRaffleSummaries(campaignIds: string[]): Promise<RafflePresentation> {
  if (!campaignIds.length) return { orders: [], summaries: {}, complete: true };
  if (campaignIds.length > 100) throw new Error("Limite de campanhas por consulta.");
  return cachedRaffleSummaries([...new Set(campaignIds)].sort().join(","));
}
