/** Lê em blocos internos; a interface continua mostrando uma única lista. */
export async function collectShipmentQueueRows<T>(
  readPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  all: boolean,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await readPage(from, from + 999);
    if (error) throw new Error(`Falha ao carregar a fila de envios: ${error.message}`);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < 1000 || (!all && rows.length > 1000)) break;
  }
  return rows;
}

/**
 * Processa itens com concorrência limitada, preservando a ordem dos
 * resultados. Evita rajadas de dezenas de consultas simultâneas ao
 * Supabase (contenção de pool/Disk IO) sem voltar ao sequencial puro.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
