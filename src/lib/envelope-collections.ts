import type { EnvelopeUnit } from "./envelopes";

export const envelopeCollectionOptions = [
  ["all", "Todas as coleções"],
  ["lendas", "Lendas"],
  ["estrelas", "Estrelas"],
  ["desafiante", "Desafiante"],
  ["natal", "Natal das Legends"],
  ["live", "Prêmios de sorteios"],
] as const;
export type EnvelopeCollection = typeof envelopeCollectionOptions[number][0];
export function isEnvelopeCollection(value: string): value is EnvelopeCollection {
  return envelopeCollectionOptions.some(([id]) => id === value);
}
export function envelopeCollectionOf(unit: Pick<EnvelopeUnit, "order">): string {
  return unit.order?.catalog_id ?? "live";
}
export function envelopeCardBack(catalogId?: string | null, snapshot?: { card_back_image?: string } | null): string {
  // Only trusted, shipped assets; historical snapshots keep their edition.
  if (snapshot?.card_back_image === "/envelopes/card-back-natal-v1.webp" || catalogId === "natal") return "/envelopes/card-back-natal-v1.webp";
  return "/envelopes/card-back-v1.webp";
}
