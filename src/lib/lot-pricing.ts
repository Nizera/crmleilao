/** Cálculo em centavos; arremate_value continua sendo o valor líquido cobrado. */
export function lotPricing(original: string, discount = "", voucher = "", percentage = "") {
  const cents = (value: string) => {
    if (!/^\d{1,9}([.,]\d{1,2})?$/.test(value.trim())) throw new Error("Informe um valor válido em reais.");
    return Math.round(Number(value.replace(",", ".")) * 100);
  };
  const gross = cents(original);
  const manual = discount.trim() ? cents(discount) : 0;
  const credit = voucher.trim() ? cents(voucher) : 0;
  const rate = percentage.trim();
  if (rate && (!/^\d{1,3}([.,]\d{1,2})?$/.test(rate) || Number(rate.replace(",", ".")) > 100)) {
    throw new Error("Informe um percentual entre 0 e 100, com até duas casas decimais.");
  }
  const basisPoints = rate ? Math.round(Number(rate.replace(",", ".")) * 100) : 0;
  const percentageDiscount = Math.round(gross * basisPoints / 10_000);
  const off = manual + credit + percentageDiscount;
  if (off > gross) throw new Error("O desconto não pode ser maior que o valor do lote.");
  return {
    original: gross / 100,
    discount: off / 100,
    voucher: credit / 100,
    total: (gross - off) / 100,
    /** Percentual informado (0 quando o desconto foi só em R$/voucher). */
    percentage: basisPoints / 100,
  };
}

const formatPercent = (value: number) => {
  const rounded = Math.round(value * 100) / 100;
  const text = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2).replace(/0$/, "").replace(".", ",");
  return text;
};

/**
 * Selo de desconto ("-30%") exibido ao lado do valor original riscado.
 *
 * Usa o percentual explícito gravado no lote quando existe. Sem ele
 * (lotes antigos ou migration ainda não aplicada), deriva do desconto
 * total sobre o original — só apresentação, nenhum valor muda.
 */
export function discountPercentLabel(
  value: number,
  discount: number | null | undefined,
  explicitPercent?: number | string | null,
): string | null {
  const explicit = Number(explicitPercent ?? 0);
  if (Number.isFinite(explicit) && explicit > 0) {
    return `-${formatPercent(Math.min(100, explicit))}%`;
  }
  const offCents = Math.round(Number(discount ?? 0) * 100);
  const originalCents = Math.round(Number(value) * 100) + offCents;
  if (offCents <= 0 || originalCents <= 0) return null;
  const derived = (offCents / originalCents) * 100;
  const rounded = Math.abs(derived - Math.round(derived)) < 0.05
    ? Math.round(derived)
    : Math.round(derived * 10) / 10;
  if (rounded <= 0) return null;
  return `-${formatPercent(Math.min(100, rounded))}%`;
}

/**
 * Valores iniciais dos campos de desconto ao editar um lote.
 *
 * Com percentual gravado, o campo percentual volta preenchido e o campo
 * "outro desconto (R$)" recebe só o restante (total − voucher − parte do
 * percentual), para o total não contar o percentual duas vezes. Se o
 * percentual gravado não couber no desconto atual (dado inconsistente),
 * cai no comportamento antigo: percentual vazio e desconto todo em R$,
 * preservando o valor líquido exatamente como está.
 */
export function lotDiscountDefaults(lot: {
  arremate_value: number;
  discount_amount?: number | null;
  voucher_amount?: number | null;
  discount_percent?: number | string | null;
}): { percentage: string; manual: string } {
  const discountCents = Math.round(Number(lot.discount_amount ?? 0) * 100);
  const voucherCents = Math.round(Number(lot.voucher_amount ?? 0) * 100);
  const legacyManual = String(Math.max(0, discountCents - voucherCents) / 100);
  const percent = Number(lot.discount_percent ?? 0);
  if (!Number.isFinite(percent) || percent <= 0) {
    return { percentage: "", manual: legacyManual };
  }
  const originalCents = Math.round(Number(lot.arremate_value) * 100) + discountCents;
  const percentCents = Math.round(
    (originalCents * Math.round(percent * 100)) / 10_000,
  );
  const manualCents = discountCents - voucherCents - percentCents;
  if (manualCents < -1) {
    return { percentage: "", manual: legacyManual };
  }
  return {
    percentage: formatPercent(percent).replace(",", "."),
    manual: manualCents > 0 ? (manualCents / 100).toFixed(2) : "",
  };
}
