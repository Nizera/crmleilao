export function envelopeSimulationSeed(perPack: number) {
  if (!Number.isInteger(perPack) || perPack < 0 || perPack > 100) throw new Error("Quantidade de simulação inválida.");
  return (["lendas","estrelas","desafiante"] as const).flatMap(pack =>
    Array.from({length:perPack}, (_,index) => ({
      id:`simulation-${pack}-${index}`, pack,
      createdAt:"2026-12-05T00:00:00.000Z", openedAt:null,
    })));
}
