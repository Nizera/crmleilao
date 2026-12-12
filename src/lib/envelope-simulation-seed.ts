export function envelopeSimulationSeed(perPack: number) {
  if (!Number.isInteger(perPack) || perPack < 0 || perPack > 100) throw new Error("Quantidade de simulação inválida.");
  return (["lendas","estrelas","desafiante","natal"] as const).flatMap(pack =>
    Array.from({length:perPack}, (_,index) => ({
      id:`simulation-${pack}-${index}`, pack,
      createdAt:"2026-12-05T00:00:00.000Z", openedAt:null,
    })));
}

// Upgrade existing browser simulations without resetting discoveries or refilling
// packs already opened. Stable IDs make this safe on reload and React remounts.
export function addNatalSimulationSeed<T extends { id: string }>(current: T[]) {
  const existing = new Set(current.map(item => item.id));
  const missing = envelopeSimulationSeed(100).filter(item => item.pack === "natal" && !existing.has(item.id));
  return missing.length ? [...current, ...missing] : current;
}
