// Normaliza um telefone brasileiro para E.164.
export function toE164(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;

  const withDdi = digits.startsWith("55") ? digits : `55${digits}`;
  // 55 + DDD (2) + número (8 ou 9)
  if (withDdi.length !== 12 && withDdi.length !== 13) return null;
  if (withDdi.length === 12 && withDdi.slice(4, 6) === "0") return null;

  return `+${withDdi}`;
}

export function brazilianCustomerPhoneCandidates(raw: string): string[] {
  const digits = raw.replace(/\D/g, "");
  const domestic = !raw.trimStart().startsWith("+") && (digits.length === 10 || digits.length === 11);
  const phone = domestic ? `+55${digits}` : toE164(raw);
  if (!phone) return [];

  const mobile = /^\+55([1-9]\d)(9)?([6-9]\d{7})$/.exec(phone);
  if (!mobile) return [phone];

  const [, areaCode, ninthDigit, subscriber] = mobile;
  return [phone, `+55${areaCode}${ninthDigit ? "" : "9"}${subscriber}`];
}

/**
 * Gera filtros PostgREST (`.or(...)`) para busca de clientes por telefone
 * (incluindo variação do 9º dígito e últimos 8 dígitos) ou por nome completo/parcial.
 */
export function customerSearchFilters(query: string): string[] {
  const raw = query.trim();
  const digits = raw.replace(/\D/g, "").slice(0, 20);
  const name = raw.replace(/[,'"%()\\]/g, " ").trim().slice(0, 64);

  const filters: string[] = [];
  if (digits.length >= 4) {
    filters.push(`phone_e164.ilike.%${digits}%`);
    if (digits.length >= 8) {
      filters.push(`phone_e164.ilike.%${digits.slice(-8)}%`);
    }
    for (const candidate of brazilianCustomerPhoneCandidates(raw)) {
      filters.push(`phone_e164.eq.${candidate}`);
    }
  }

  const tokens = name
    .split(/\s+/)
    .filter((token) => token.length >= 2 && /[a-zA-ZÀ-ÿ]/.test(token))
    .slice(0, 4);
  if (tokens.length === 1) {
    filters.push(`name.ilike.%${tokens[0]}%`);
  } else if (tokens.length > 1) {
    filters.push(`and(${tokens.map((token) => `name.ilike.%${token}%`).join(",")})`);
  }

  return [...new Set(filters)];
}
