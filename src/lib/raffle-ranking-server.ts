import "server-only";
import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";

export type RaffleBuyer = { name: string; quantity: number; position: number };

// Ranking público (nomes mascarados pela própria RPC): cache curto
// compartilhado para a página da rifa não bater no banco a cada visita.
// O timeout de 09/12 (57014) foi transitório sob carga; com cache de
// 30s a consulta roda no máximo 2x/min por campanha. Falha não é
// cacheada: lança dentro e o fallback null continua valendo fora.
const cachedRanking = unstable_cache(
  async (campaign: string): Promise<RaffleBuyer[]> => {
    const { data, error } = await createAdminClient().rpc(
      "get_public_raffle_buyer_ranking",
      { p_campaign: campaign },
    );
    if (error) throw error;
    return data as RaffleBuyer[];
  },
  ["raffle-buyer-ranking-v1"],
  { revalidate: 30 },
);

export async function getRaffleBuyerRanking(campaign: string): Promise<RaffleBuyer[] | null> {
  try {
    return await cachedRanking(campaign);
  } catch (error) {
    console.error(
      "[raffle-ranking] consulta indisponível",
      (error as { code?: string })?.code ?? "sem código",
    );
    return null;
  }
}
