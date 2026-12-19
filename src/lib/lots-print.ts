import type { Lot } from "@/lib/lots";

/**
 * Agrupamento da impressão "Imprimir tudo" da tela de Lotes: uma lista só,
 * agrupada por cliente em ordem alfabética, tudo de cada cliente junto —
 * mesmo padrão do relatório de separação. Valores em centavos para o
 * subtotal/total fecharem sem erro de ponto flutuante.
 *
 * `arremate_value` é o líquido cobrado; o arrematado original é
 * líquido + `discount_amount` (ver lot-pricing).
 */
export type LotPrintGroup = {
  customerId: string;
  name: string;
  phone: string;
  lots: Lot[];
  grossCents: number;
  discountCents: number;
  netCents: number;
};

const cents = (value: number | null | undefined) =>
  Math.round(Number(value ?? 0) * 100);

export function groupLotsForPrint(lots: Lot[]): {
  groups: LotPrintGroup[];
  grossCents: number;
  discountCents: number;
  netCents: number;
} {
  const byCustomer = new Map<string, LotPrintGroup>();
  for (const lot of lots) {
    const customerId = lot.customer_id || "sem-cliente";
    let group = byCustomer.get(customerId);
    if (!group) {
      group = {
        customerId,
        name: lot.customer?.name?.trim() || "Sem nome",
        phone: lot.customer?.phone_e164 ?? "",
        lots: [],
        grossCents: 0,
        discountCents: 0,
        netCents: 0,
      };
      byCustomer.set(customerId, group);
    }
    const net = cents(lot.arremate_value);
    const discount = cents(lot.discount_amount);
    group.lots.push(lot);
    group.netCents += net;
    group.discountCents += discount;
    group.grossCents += net + discount;
  }

  const groups = [...byCustomer.values()].sort((a, b) =>
    a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }),
  );
  // Dentro do cliente, ordem de cadastro (mais antigo primeiro).
  for (const group of groups) {
    group.lots.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  return {
    groups,
    grossCents: groups.reduce((sum, g) => sum + g.grossCents, 0),
    discountCents: groups.reduce((sum, g) => sum + g.discountCents, 0),
    netCents: groups.reduce((sum, g) => sum + g.netCents, 0),
  };
}
