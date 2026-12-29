import type { EnvelopeUnit } from "./envelopes";

export const envelopeCollectionOptions = [
  ["all", "Todas as coleções"],
  ["lendas", "Lendas"],
  ["estrelas", "Estrelas"],
  ["desafiante", "Desafiante"],
  ["natal", "Natal das Legends"],
  ["ano-novo", "Ano Novo das Legends"],
] as const;
export type EnvelopeCollection = typeof envelopeCollectionOptions[number][0];
export function isEnvelopeCollection(value: string): value is EnvelopeCollection {
  return envelopeCollectionOptions.some(([id]) => id === value);
}
export function envelopeCollectionOf(unit: Pick<EnvelopeUnit, "order">): string | null {
  return unit.order?.catalog_id ?? null;
}
export function envelopeCardBack(catalogId?: string | null, snapshot?: { card_back_image?: string } | null): string {
  if (catalogId === "ano-novo") return "/envelopes/card-back-ano-novo-2027.png";
  // Only trusted, shipped assets; historical snapshots keep their edition.
  if (snapshot?.card_back_image === "/envelopes/card-back-natal-v1.webp" || catalogId === "natal") return "/envelopes/card-back-natal-v1.webp";
  return "/envelopes/card-back-v1.webp";
}

// A complimentary order is marked paid only so its recipient can open it.
export function isPurchasedPack(unit: Pick<EnvelopeUnit,"order"|"customer_id">) {
  const o=unit.order;
  return !!o && o.customer_id===unit.customer_id && o.kind==="pack" && o.status==="paid"
    && !!o.paid_at && !o.admin_grant_batch && !o.grant_logistics_id && o.refunded_cents===0 && o.amount_cents>0;
}
