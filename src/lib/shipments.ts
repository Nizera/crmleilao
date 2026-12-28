/**
 * Tipos e utilitários dos envios (F4) — compartilhados entre servidor e
 * cliente. Sem dependência de servidor aqui (importável em "use client").
 */

export type ShipmentStatus =
  | "pending"
  | "released"
  | "posted"
  | "delivered"
  | "cancelled";

export type ShipmentCostSummary = { labels: number; cancelled: number; emissionTotal: number; currentTotal?: number; adjustmentTotal?: number; changedLabels?: number; unknownPrices: number; legacyPrices: number };

export const SHIPMENT_STATUSES: ShipmentStatus[] = [
  "pending",
  "released",
  "posted",
  "delivered",
  "cancelled",
];

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  pending: "Etiqueta pendente",
  released: "Aguardando postagem",
  posted: "Postado",
  delivered: "Entregue",
  cancelled: "Cancelado",
};

export type ShipmentVolume = {
  height: number;
  width: number;
  length: number;
  weight: number;
};

export type ShipmentLotRef = {
  id: string;
  code: string;
  title: string;
  auction_date?: string;
};

/** Snapshot do destinatário gravado na emissão da etiqueta. */
export type ShipmentAddress = {
  name: string;
  address: string;
  number?: string | null;
  complement?: string | null;
  district: string;
  city: string;
  state_abbr: string;
  postal_code: string;
  email?: string | null;
  phone?: string | null;
  document?: string | null;
};

export type Shipment = {
  delivery_method?: "superfrete" | "motoboy";
  delivery_note?: string | null;
  cancellation_origin?: "admin" | "rollback" | "superfrete" | null;
  cancellation_reason?: string | null;
  freight_payer?: "customer" | "company";
  logisticsPending?: { id: string; code: string; title: string; quantity: number }[];
  storeOrders?: {id:string;code:string;items:{name:string;quantity:number;delivery_kind:string}[]}[];
  id: string;
  code: string;
  customer_id: string;
  batch_date: string;
  status: ShipmentStatus;
  service_id: number | null;
  service_name: string | null;
  carrier: string | null;
  price: number | null;
  original_price?: number | null;
  price_baseline_legacy?: boolean;
  price_change_count?: number;
  price_changed_at?: string | null;
  price_checked_at?: string | null;
  price_difference?: number | null;
  priceHistory?: { id: number; previous_price: number; current_price: number; observed_at: string; source: string }[];
  discount: number | null;
  delivery_time: number | null;
  insurance_value: number | null;
  volume: ShipmentVolume | null;
  address: ShipmentAddress | null;
  sf_order_id: string | null;
  tracking_code: string | null;
  tracking_url: string | null;
  label_print_url: string | null;
  paid_at: string | null;
  posted_at: string | null;
  delivered_at: string | null;
  notice_sent_at?: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  customer?: { id: string; name: string | null; phone_e164: string } | null;
  lots?: ShipmentLotRef[];
  /** Foto do conteúdo da caixa, só após frete emitido e período encerrado. */
  boxPhotos?: { id: string; url: string; createdAt: string }[];
};

/**
 * Embalagem padrão da emissão: 10 × 8 × 13 cm e 0,3 kg, independente da
 * quantidade de itens. Ajustável na tela antes da cotação — a mesma caixa
 * vai para cálculo e etiqueta (exigência da SuperFrete).
 */
export function defaultShipmentVolume(lotCount?: number): ShipmentVolume {
  void lotCount;
  return { height: 10, width: 8, length: 13, weight: 0.3 };
}

export type CatalogPackaging = {
  peso_kg: number | null; altura_cm: number | null;
  largura_cm: number | null; comprimento_cm: number | null;
  caixa_indicada: string | null;
};
/**
 * Pré-preenchimento da etiqueta a partir dos itens do catálogo dos lotes:
 * peso soma os itens com peso cadastrado; dimensões vêm do item de maior
 * caixa (maior volume); caixa indicada é a desse item. Sem nenhum dado
 * cadastrado, mantém o padrão atual. Tudo continua editável na tela.
 */
export function suggestedShipmentVolume(items: CatalogPackaging[]): ShipmentVolume & { caixa: string | null } {
  const base = defaultShipmentVolume();
  const weights = items.map(i => i.peso_kg).filter((v): v is number => v !== null && v > 0);
  const boxed = items.filter(i => i.altura_cm && i.largura_cm && i.comprimento_cm)
    .sort((a, b) => (b.altura_cm! * b.largura_cm! * b.comprimento_cm!) - (a.altura_cm! * a.largura_cm! * a.comprimento_cm!));
  const biggest = boxed[0];
  return {
    height: biggest?.altura_cm ?? base.height,
    width: biggest?.largura_cm ?? base.width,
    length: biggest?.comprimento_cm ?? base.length,
    weight: weights.length ? Math.round(weights.reduce((a, b) => a + b, 0) * 1000) / 1000 : base.weight,
    caixa: biggest?.caixa_indicada ?? items.find(i => i.caixa_indicada)?.caixa_indicada ?? null,
  };
}

/** Só antes da postagem dá para cancelar (regra da SuperFrete). */
export function canCancelShipment(status: ShipmentStatus): boolean {
  return status === "pending" || status === "released";
}

/** Etiqueta ainda não paga: ação é pagar (ou cancelar). */
export function canPayShipment(status: ShipmentStatus): boolean {
  return status === "pending";
}
