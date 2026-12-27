/** Validações puras da edição/exclusão de item do catálogo (Estoque). */

/** Preço inicial de referência em reais ("45", "45,90", "") -> centavos ou null. */
export function parsePrecoCents(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text.replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(value) || value < 0 || value > 100000) {
    throw new Error("Preço inicial inválido (use valor maior ou igual a zero, ex.: 45,90).");
  }
  return Math.round(value * 100);
}

/** Peso/medida opcional: vazio vira null; preenchido precisa ser positivo. */
export function parsePositiveNumber(raw: string, label: string, max: number): number | null {
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text.replace(",", "."));
  if (!Number.isFinite(value) || value <= 0 || value > max) {
    throw new Error(`${label} inválido (use número maior que zero, ex.: 0,45).`);
  }
  return Math.round(value * 1000) / 1000;
}

export type CatalogDeleteDecision =
  | { action: "delete" }
  | { action: "archive"; reason: string };

/**
 * Item com saldo ou vinculado a programação não é apagado: arquiva
 * (ativo=false), some das buscas e preserva histórico/lotes/financeiro.
 * Sem vínculo e saldo zero, exclui de verdade.
 */
export function catalogDeleteDecision(input: { qtyOnHand: number; linkedLots: number }): CatalogDeleteDecision {
  if (input.linkedLots > 0) {
    return {
      action: "archive",
      reason: `vinculado a ${input.linkedLots} lote(s) de programação`,
    };
  }
  if (input.qtyOnHand > 0) {
    return { action: "archive", reason: `com saldo de ${input.qtyOnHand} un. em estoque` };
  }
  return { action: "delete" };
}
