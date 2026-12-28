import type { LotStatus } from "@/lib/lots";
import { spWeekdayKey, type FreightDayKey } from "@/lib/freight";

export type ScopeLot = {
  id: string; code: string; title: string; status: LotStatus;
  arremate_value: number | string; paid_at: string | null; created_at: string;
  discount_amount?:number; voucher_amount?:number;
  shipping_date: string | null; customer_id: string; charge_id: string | null;
  customer: { id: string; name: string | null; email?: string | null; created_at?: string } | null;
};
export type ScopeCharge = {
  id: string; customer_id: string; status: string; amount: number | string;
  freight_amount: number | string; paid_at: string | null; expires_at: string | null;
};
export type ScopeShipment = { lot_id: string; shipment_id: string; shipment: { id: string; status: string } | null };
export type ScopeFreightUsage = { charge_id: string; shipment_id: string; shipment: { status: string } | null };
export type ScopeFreightItem = { charge_id: string; first_lot_id: string | null; freight_period: string; freight_amount: number | string };
export type ScopeFreightObligation = { customer_id: string; shipping_date: string; status: string; consumed_at?: string | null };
export type PeriodFreightStats = { total: number; byDay: Record<FreightDayKey, number>; paidCount: number; carriedCount: number; pendingCount: number; reservedCount: number };

/** Valores de Pix podem reunir vários leilões: o dashboard soma somente sua parcela em lotes. */
export function pendingAmountByCharge(lots: ScopeLot[]) {
  const totals = new Map<string, number>();
  for (const lot of lots) if (lot.status === "pending_payment" && lot.charge_id) {
    totals.set(lot.charge_id, (totals.get(lot.charge_id) ?? 0) + Number(lot.arremate_value));
  }
  return totals;
}

/** Frete pertence ao primeiro lote do pacote; créditos anteriores cobrem, mas não geram nova receita. */
export function computePeriodFreight(
  allLots: ScopeLot[], lots: ScopeLot[], charges: ScopeCharge[],
  links: ScopeShipment[], usage: ScopeFreightUsage[], items: ScopeFreightItem[], obligations: ScopeFreightObligation[] = [],
): PeriodFreightStats {
  const selected = new Set(lots.filter(l => l.status !== "cancelled").map(l => l.id));
  const approved = new Map(charges.filter(c => c.status === "approved" && Number(c.freight_amount) > 0).map(c => [c.id, c]));
  void links; void usage; // mantidos na assinatura; pendência usa obrigações unificadas
  const firstByCharge = new Map<string, string>();
  for (const lot of [...allLots].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
    if (lot.charge_id && lot.status !== "cancelled" && !firstByCharge.has(lot.charge_id)) firstByCharge.set(lot.charge_id, lot.id);
  }
  const paidCustomers = new Set<string>();
  let total = 0;
  const byDay: Record<FreightDayKey, number> = { ter: 0, qua: 0, qui: 0, sex: 0, sab: 0, dom: 0, seg: 0 };
  const addPaid = (charge: ScopeCharge, amount: number) => {
    total += amount;
    paidCustomers.add(charge.customer_id);
    const day = charge.paid_at ? spWeekdayKey(charge.paid_at) : null;
    if (day) byDay[day] += amount;
  };
  const itemsByCharge = new Map<string, ScopeFreightItem[]>();
  for (const item of items) itemsByCharge.set(item.charge_id, [...(itemsByCharge.get(item.charge_id) ?? []), item]);
  for (const charge of approved.values()) {
    const parts = itemsByCharge.get(charge.id) ?? [];
    if (parts.length) {
      const seen = new Set<string>();
      for (const part of parts) {
        if (seen.has(part.freight_period)) continue;
        seen.add(part.freight_period);
        if (selected.has(part.first_lot_id ?? firstByCharge.get(charge.id) ?? "")) {
          addPaid(charge, Number(part.freight_amount));
        }
      }
    } else if (selected.has(firstByCharge.get(charge.id) ?? "")) {
      addPaid(charge, Number(charge.freight_amount));
    }
  }
  // Pendência vem da obrigação unificada do cliente+data de envio dos lotes
  // do período. Pago (qualquer modalidade) e liberado pela empresa resolvem;
  // sem obrigação não é frete pendente. Reserved é Pix gerado aguardando.
  const obligationByCustomerDate = new Map<string, string>();
  const obligationRank = (o: ScopeFreightObligation) =>
    o.status === "due" ? 4 : o.status === "reserved" ? 3
    : (o.status === "paid" || o.status === "company") && !o.consumed_at ? 2
    : o.status === "cancelled" ? 0 : 1;
  const obligationRankByKey = new Map<string, number>();
  for (const o of obligations) {
    const key = `${o.customer_id}:${o.shipping_date}`;
    // A obrigação viva manda: devido novo da mesma data (caixa anterior
    // já postada) não some atrás da paga consumida, e cancelada antiga
    // não sobrescreve a ativa.
    if (obligationRank(o) >= (obligationRankByKey.get(key) ?? -1)) {
      obligationRankByKey.set(key, obligationRank(o));
      obligationByCustomerDate.set(key, o.status);
    }
  }
  const dueCustomers = new Set<string>();
  const reservedCustomers = new Set<string>();
  const resolvedCustomers = new Set<string>();
  for (const lot of lots) if (lot.status !== "cancelled" && lot.shipping_date) {
    const status = obligationByCustomerDate.get(`${lot.customer_id}:${lot.shipping_date}`);
    if (status === "due") dueCustomers.add(lot.customer_id);
    else if (status === "reserved") reservedCustomers.add(lot.customer_id);
    else if (status === "paid" || status === "company") resolvedCustomers.add(lot.customer_id);
  }
  for (const id of dueCustomers) reservedCustomers.delete(id);
  return {
    total: Math.round(total * 100) / 100, paidCount: paidCustomers.size,
    byDay: Object.fromEntries(Object.entries(byDay).map(([day, amount]) => [day, Math.round(amount * 100) / 100])) as Record<FreightDayKey, number>,
    carriedCount: [...resolvedCustomers].filter(id => !dueCustomers.has(id) && !reservedCustomers.has(id) && !paidCustomers.has(id)).length,
    pendingCount: dueCustomers.size,
    reservedCount: reservedCustomers.size,
  };
}
