import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
/** IDs must come from a session-authorized campaign detail or own-awards RPC. Never returns numbers/buyers. */
export async function readPrizeImages(prizeIds: string[], awardIds: string[] = []) {
  const photos = new Map<string, string[]>();
  const db = createAdminClient();
  // Foto é enfeite: falha transitória (log de 08/12) não pode derrubar a
  // página da rifa. Tenta de novo e, se persistir, registra o erro real e
  // segue sem as fotos.
  const query = async <T,>(run: () => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>) => {
    let result = await run();
    for (let attempt = 1; result.error && result.error.code !== "42703" && attempt < 3; attempt++) {
      await new Promise(resolve => setTimeout(resolve, attempt * 400));
      result = await run();
    }
    if (result.error && result.error.code !== "42703") {
      console.error("[rifas] falha ao carregar fotos dos prêmios", result.error.code, result.error.message);
      return [] as T[];
    }
    return result.data ?? [];
  };
  if (prizeIds.length) {
    const rows = await query<{ id: string; image_urls: string[] | null }>(() =>
      db.from("raffle_prizes").select("id,image_urls").in("id", prizeIds.slice(0, 200)));
    for (const row of rows) photos.set(row.id, row.image_urls ?? []);
  }
  if (awardIds.length) {
    const rows = await query<{ id: string; prize: unknown }>(() =>
      db.from("raffle_awards").select("id,prize:raffle_prizes(image_urls)").in("id", awardIds.slice(0, 200)));
    for (const row of rows) { const prize = row.prize as unknown as { image_urls?: string[] } | null; photos.set(row.id, prize?.image_urls ?? []); }
  }
  return photos;
}
