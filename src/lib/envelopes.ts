export type EnvelopeCatalog = { remaining?: number; id: string; name: string; price_cents: number; image: string; card_back_image?: string; pilot_only?: boolean; players: string[]; chances: number[]; active: boolean };
export type EnvelopeOrder = {
  id: string; code: string; customer_id: string; kind: "pack" | "freight"; catalog_id: string | null;
  quantity: number; snapshot: EnvelopeCatalog; amount_cents: number; status: string;
  external_reference: string; mp_order_id: string | null; qr_code: string | null;
  qr_code_base64: string | null; ticket_url: string | null; expires_at: string | null;
  paid_at: string | null; created_at: string; fee_cents: number; refunded_cents: number;
  reservation_expires_at?: string | null; checked_at?: string | null;
  freight_cents?: number;
  shipping_date?: string | null;
  admin_grant_batch?: string | null;
  grant_logistics_id?: string | null;
};
export type EnvelopeUnit = { progress?: import("./envelope-album").AlbumProgress; discovery?: import("./envelope-album").DiscoveryStatus; id: string; order_id: string | null; customer_id: string; sequence: number; player: string | null; rarity: string | null; opened_at: string | null; logistics_id: string | null; created_at: string; order: (Pick<EnvelopeOrder, "customer_id" | "kind" | "paid_at" | "refunded_cents" | "grant_logistics_id" | "id" | "code" | "catalog_id" | "snapshot" | "amount_cents" | "quantity" | "status" | "admin_grant_batch"> & { grant_logistics?: EnvelopeUnit["logistics"] }) | null; logistics?: { moved_at: string | null; shipment_id: string | null; shipping_date: string; cancelled_at: string | null; shipment?: { status: string; tracking_code: string | null } | null } | null };
export type EnvelopeFreight = { status: "included" | "paid" | "existing" | "awaiting" | "due"; amount_cents: number; order_id?: string | null; shipping_date: string };
export type EnvelopePanelState = { serverNow?: number; collectionTotal?: number; ordersTotal?: number; hasShipping?: boolean; enabled: boolean; pilot?: boolean; catalog: EnvelopeCatalog[]; orders: EnvelopeOrder[]; units: EnvelopeUnit[]; freight: EnvelopeFreight; freights?: EnvelopeFreight[]; checkoutFreight?: EnvelopeFreight; };
export const envelopeMoney = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const envelopePaymentLabels: Record<string, string> = { creating: "Preparando Pix", pending: "Aguardando Pix", paid: "Pago", cancelled: "Cancelado", expired: "Expirado", failed: "Não aprovado", refunded: "Estornado", review: "Em análise" };
export function envelopeDelivery(unit: EnvelopeUnit) {
  // Prêmio de sorteio (sem pedido) não tem pagamento: segue direto para a
  // separação/etiqueta como item replacement, sem bloqueio financeiro.
  if (unit.logistics?.cancelled_at) return unit.order ? "Pagamento em análise ou estornado" : "Cancelado";
  if (unit.order && unit.order.status !== "paid") return "Pagamento em análise ou estornado";
  if (!unit.opened_at) return "Para abrir";
  const status = unit.logistics?.shipment?.status;
  if (status === "delivered") return "Entregue";
  if (status === "posted") return "Enviado";
  if (unit.logistics?.shipment_id) return "Etiqueta emitida";
  return unit.logistics?.moved_at ? "Na sua caixa" : "A separar";
}

export const envelopeUnitOrigin = (unit: EnvelopeUnit) => unit.order?.admin_grant_batch ? "Pacote prêmio" : unit.order?.code ?? "Prêmio sorteio live";

export function mergeEnvelopeUnits(current: EnvelopeUnit[], incoming: EnvelopeUnit[]) {
  const updates = new Map(incoming.map(unit => [unit.id, unit]));
  return [...current.map(unit => {
    const update = updates.get(unit.id); updates.delete(unit.id); return update ?? unit;
  }), ...updates.values()];
}

/** Prazo local do Pix do pacotinho: 10 minutos, independente da validade
 * minima de 30 minutos que o provedor exige para o QR. Vencido o prazo, o
 * servidor cancela a order no Mercado Pago e libera o frete reservado. */
export function envelopeReservationDeadline(order: Pick<EnvelopeOrder, "reservation_expires_at" | "created_at">): string {
  return order.reservation_expires_at || new Date(Date.parse(order.created_at) + 10 * 60_000).toISOString();
}
export function envelopeReservationExpired(order: Pick<EnvelopeOrder, "reservation_expires_at" | "created_at">, now = Date.now()): boolean {
  return Date.parse(envelopeReservationDeadline(order)) <= now;
}
