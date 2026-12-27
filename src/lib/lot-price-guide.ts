/**
 * Guia de preço inicial por formato/tipo na Programação.
 *
 * Padrões históricos confirmados por Daniel em 2026-12-27, depois de lotes
 * montados acima da prática anterior (Gold Crumple avulsa a R$ 35 em vez de
 * R$ 30, dupla Prizm a R$ 55 em vez de R$ 50, perfilada a R$ 65 em vez de
 * R$ 70). É guia, não trava: preço alterado de propósito (ex.: Gustavo Gomez
 * a R$ 130 e Luis Díaz a R$ 150 no mesmo dia) continua permitido — a tela só
 * avisa que fugiu do padrão.
 *
 * Escudo (código 1) e perfilada (código 13) sempre valem mais que jogador.
 */

export type PriceGuideFormat = "prizm" | "gold_crumple" | "legends" | "variedades" | "desconhecido";

export interface PriceGuide {
  format: PriceGuideFormat;
  /** Rótulo curto do tipo detectado, ex.: "Prizm dupla comum". */
  label: string;
  itemCount: number;
  /** Inicial padrão histórico em centavos, quando há padrão fechado. */
  suggestedCents: number | null;
  /** Faixa padrão [mínimo, máximo] em centavos (escudo Prizm: R$ 55–65). */
  rangeCents: [number, number] | null;
  /** Piso exclusivo: inicial precisa ficar acima disto (escudo/perfilada). */
  floorCents: number | null;
  note: string;
}

export interface PriceGuideInput {
  title: string;
  description?: string;
  /** Itens de Variedades vinculados ao lote (catálogo do Estoque). */
  catalogoIds?: string[];
  /** Preço de referência do item de Variedades (preco_cents do catálogo). */
  referenceCents?: number | null;
}

export type PriceAssessmentStatus = "ok" | "acima" | "abaixo" | "sem-padrao";
export interface PriceAssessment {
  status: PriceAssessmentStatus;
  message: string;
}

const norm = (s: string) =>
  s.toUpperCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/**
 * Nomes fortes da Prizm avulsa (R$ 40 em vez de R$ 35): os 20 jogadores
 * Legends mais Neymar. Lista editável — Daniel ajusta se a prática mudar.
 */
const STRONG_NAMES = [
  "MESSI", "CRISTIANO RONALDO", "CR7", "MBAPPE", "HAALAND", "YAMAL",
  "VINI JR", "VINICIUS", "BELLINGHAM", "NEYMAR", "SALAH", "MODRIC",
  "VALVERDE", "LUIS DIAZ", "HAKIMI", "DAVIES", "PULISIC", "GAKPO",
  "DOKU", "HEUNG-MIN SON", "RAUL JIMENEZ", "CAICEDO",
];

/** Pares Legends (mesmo jogador, duas raridades) com preço histórico fechado. */
const LEGENDS_PAIR_CENTS: Record<string, number> = {
  "MESSI|BRONZE+LILAS": 4500,
  "VINI|LILAS+OURO": 7500,
  "YAMAL|BRONZE+OURO": 9500,
  "HAALAND|OURO+PRATA": 10000,
  "MBAPPE|BRONZE+PRATA": 7000,
  "BELLINGHAM|BRONZE+OURO": 6500,
};
/** Par Legends Ouro/Prata genérico (jogador sem preço próprio na tabela). */
const LEGENDS_GENERIC_OURO_PRATA_CENTS = 7000;
/** CR7 Prata avulsa. */
const CR7_PRATA_CENTS = 10000;

const LEGENDS_PLAYERS: Array<[string, string[]]> = [
  ["MESSI", ["MESSI"]],
  ["CR7", ["CR7", "CRISTIANO RONALDO"]],
  ["VINI", ["VINI JR", "VINICIUS"]],
  ["YAMAL", ["YAMAL"]],
  ["HAALAND", ["HAALAND"]],
  ["MBAPPE", ["MBAPPE"]],
  ["BELLINGHAM", ["BELLINGHAM"]],
  ["DIAZ", ["LUIS DIAZ", "DIAZ"]],
  ["SALAH", ["SALAH"]],
  ["MODRIC", ["MODRIC"]],
  ["VALVERDE", ["VALVERDE"]],
  ["HAKIMI", ["HAKIMI"]],
  ["DAVIES", ["DAVIES"]],
  ["PULISIC", ["PULISIC"]],
  ["GAKPO", ["GAKPO"]],
  ["DOKU", ["DOKU"]],
  ["SON", ["HEUNG-MIN SON", "SON"]],
  ["RAUL", ["RAUL JIMENEZ", "RAUL"]],
  ["CAICEDO", ["CAICEDO"]],
];

const canonRarity = (r: string) => (r === "DOURADA" ? "OURO" : r);

function raritiesIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\b(OURO|DOURADA|PRATA|BRONZE|LILAS)\b/g)) {
    found.push(canonRarity(match[1]));
  }
  return found;
}

function legendsPlayerIn(text: string): string | null {
  for (const [key, aliases] of LEGENDS_PLAYERS) {
    if (aliases.some(a => new RegExp(`\\b${a.replace(/[-]/g, "\\-")}\\b`).test(text))) return key;
  }
  return null;
}

/** Códigos de álbum no título (BRA13, ARG17, FWC1...), na ordem em que aparecem. */
function albumCodes(text: string): Array<{ code: string; number: number }> {
  const codes: Array<{ code: string; number: number }> = [];
  for (const match of text.matchAll(/\b([A-Z]{2,3})(\d{1,2})\b/g)) {
    if (match[1] === "CR") continue; // CR7 não é código de álbum
    codes.push({ code: match[0], number: Number(match[2]) });
  }
  return codes;
}

function groupCount(text: string, fallback: number): number {
  if (/\bDUPLA\b|\bPAR\b/.test(text)) return Math.max(2, fallback);
  if (/\bTRIO\b/.test(text)) return Math.max(3, fallback);
  if (/\bQUARTETO\b/.test(text)) return Math.max(4, fallback);
  if (/\bQUINTETO\b/.test(text)) return Math.max(5, fallback);
  const kit = text.match(/\bKIT\s+(\d{1,2})\b/);
  if (kit) return Math.max(Number(kit[1]), fallback);
  return fallback;
}

function guide(partial: Partial<PriceGuide> & Pick<PriceGuide, "format" | "label">): PriceGuide {
  return {
    itemCount: 1,
    suggestedCents: null,
    rangeCents: null,
    floorCents: null,
    note: "",
    ...partial,
  };
}

function prizmOrGoldGuide(format: "prizm" | "gold_crumple", text: string): PriceGuide {
  const name = format === "prizm" ? "Prizm" : "Gold Crumple";
  const codes = albumCodes(text);
  const itemCount = groupCount(text, Math.max(codes.length, 1));
  const hasPerfilada = codes.some(c => c.number === 13) || /\bPERFILADA\b|\bTEAM PHOTO\b/.test(text);
  const hasEscudo = codes.some(c => c.number === 1) || /\bESCUDO\b|\bTEAM LOGO\b/.test(text);
  const strong = STRONG_NAMES.some(n => text.includes(n));

  if (itemCount >= 2) {
    if (hasPerfilada || hasEscudo) {
      const kind = hasPerfilada ? "perfilada" : "escudo";
      return guide({
        format, itemCount,
        label: `${name} dupla com ${kind}`,
        // Sem preço fechado para dupla com escudo/perfilada: só o piso de
        // que escudo/perfilada valem mais que a dupla comum de jogadores.
        floorCents: format === "prizm" ? 5000 : 5000,
        note: `Dupla com ${kind} não tem preço fechado no guia; ${kind} sempre vale mais que jogador, então o inicial fica acima da dupla comum.`,
      });
    }
    return guide({
      format, itemCount,
      label: `${name} dupla comum`,
      suggestedCents: 5000,
      note: `Dupla ${name} de jogadores: inicial padrão de R$ 50.`,
    });
  }

  if (hasPerfilada) {
    return format === "prizm"
      ? guide({
          format, label: "Prizm perfilada (código 13)", suggestedCents: 7000,
          note: "Perfilada Prizm: inicial padrão de R$ 70, sempre acima de jogador.",
        })
      : guide({
          format, label: "Gold Crumple perfilada (código 13)", floorCents: 3000,
          note: "Perfilada Gold Crumple não tem preço fechado no guia, mas sempre vale mais que a avulsa de jogador (R$ 30).",
        });
  }
  if (hasEscudo) {
    return format === "prizm"
      ? guide({
          format, label: "Prizm escudo (código 1)", rangeCents: [5500, 6500],
          note: "Escudo Prizm: inicial padrão entre R$ 55 e R$ 65, sempre acima de jogador.",
        })
      : guide({
          format, label: "Gold Crumple escudo (código 1)", floorCents: 3000,
          note: "Escudo Gold Crumple não tem preço fechado no guia, mas sempre vale mais que a avulsa de jogador (R$ 30).",
        });
  }
  if (format === "gold_crumple") {
    return guide({
      format, label: "Gold Crumple avulsa (jogador)", suggestedCents: 3000,
      note: "Gold Crumple avulsa de jogador: inicial padrão de R$ 30.",
    });
  }
  if (/\bEXTRA\b/.test(text)) {
    return guide({
      format, label: "Prizm Extra Sticker",
      note: "Extra Sticker não tem preço fechado no guia; confira pelo nome do jogador.",
    });
  }
  return strong
    ? guide({
        format, label: "Prizm avulsa nome forte", suggestedCents: 4000,
        note: "Prizm avulsa de nome forte: inicial padrão de R$ 40.",
      })
    : guide({
        format, label: "Prizm avulsa comum", suggestedCents: 3500,
        note: "Prizm avulsa comum: inicial padrão de R$ 35.",
      });
}

function legendsGuide(text: string): PriceGuide {
  const rarities = raritiesIn(text);
  const player = legendsPlayerIn(text);
  const itemCount = groupCount(text, Math.max(rarities.length, 1));

  if (itemCount === 2 && rarities.length >= 2) {
    const pair = [...new Set(rarities)].sort().join("+");
    const specific = player ? LEGENDS_PAIR_CENTS[`${player}|${pair}`] : undefined;
    if (specific) {
      return guide({
        format: "legends", itemCount,
        label: `Legends par ${player} ${pair.replace("+", "/").toLowerCase()}`,
        suggestedCents: specific,
        note: "Par Legends com preço histórico fechado para este jogador e raridades.",
      });
    }
    if (pair === "OURO+PRATA") {
      return guide({
        format: "legends", itemCount,
        label: "Legends par Ouro/Prata",
        suggestedCents: LEGENDS_GENERIC_OURO_PRATA_CENTS,
        note: "Par Legends Ouro/Prata: inicial padrão de R$ 70.",
      });
    }
    return guide({
      format: "legends", itemCount,
      label: "Legends par",
      note: "Este par Legends não tem preço fechado no guia; confira pelo jogador e pelas raridades.",
    });
  }

  if (itemCount === 1 && player === "CR7" && rarities[0] === "PRATA") {
    return guide({
      format: "legends", label: "Legends CR7 Prata", suggestedCents: CR7_PRATA_CENTS,
      note: "CR7 Prata avulsa: inicial padrão de R$ 100.",
    });
  }

  return guide({
    format: "legends", itemCount,
    label: itemCount >= 2 ? "Legends dupla/kit" : "Legends avulsa",
    note: "Sem preço fechado no guia para esta combinação Legends; confira pelo jogador e pela raridade.",
  });
}

/**
 * Detecta formato/tipo pelo título do lote (e vínculo de Variedades) e
 * devolve o guia. Retorna null quando ainda não há título nem vínculo —
 * nada para sugerir.
 */
export function lotPriceGuide(input: PriceGuideInput): PriceGuide | null {
  const text = norm(`${input.title} ${input.description ?? ""}`).trim();
  const hasCatalog = (input.catalogoIds?.length ?? 0) > 0;
  if (!text && !hasCatalog && !input.referenceCents) return null;

  if (/\bGOLD CRUMPLE\b/.test(text)) return prizmOrGoldGuide("gold_crumple", text);
  if (/\bPRIZM\b|\bEXTRA STICKER\b/.test(text)) return prizmOrGoldGuide("prizm", text);

  const rarities = raritiesIn(text);
  if (rarities.length && legendsPlayerIn(text)) return legendsGuide(text);

  if (hasCatalog || input.referenceCents) {
    return guide({
      format: "variedades",
      label: "Variedades",
      suggestedCents: input.referenceCents ?? null,
      note: input.referenceCents
        ? "Variedades: inicial de referência cadastrado no item do catálogo."
        : "Variedades sem preço de referência cadastrado no item; confira no Estoque.",
    });
  }

  if (!text) return null;
  return guide({
    format: "desconhecido",
    label: "Formato não detectado",
    note: "Não reconheci Prizm, Gold Crumple, Legends ou Variedades neste título; sem sugestão de inicial.",
  });
}

const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Compara o inicial digitado com o padrão. Nunca bloqueia: só avisa. */
export function assessLotPrice(guideResult: PriceGuide, startCents: number): PriceAssessment {
  if (!startCents || startCents <= 0) {
    return { status: "sem-padrao", message: guideResult.note };
  }
  if (guideResult.rangeCents) {
    const [min, max] = guideResult.rangeCents;
    if (startCents < min) {
      return {
        status: "abaixo",
        message: `Inicial de ${brl(startCents)} está abaixo do padrão histórico de ${brl(min)} a ${brl(max)} para ${guideResult.label}. Se foi de propósito, pode manter — o guia não bloqueia.`,
      };
    }
    if (startCents > max) {
      return {
        status: "acima",
        message: `Inicial de ${brl(startCents)} está acima do padrão histórico de ${brl(min)} a ${brl(max)} para ${guideResult.label}. Se foi de propósito, pode manter — o guia não bloqueia.`,
      };
    }
    return { status: "ok", message: `Inicial dentro do padrão histórico (${brl(min)} a ${brl(max)}).` };
  }
  if (guideResult.suggestedCents !== null) {
    const suggested = guideResult.suggestedCents;
    if (startCents === suggested) {
      return { status: "ok", message: `Inicial no padrão histórico de ${brl(suggested)}.` };
    }
    return {
      status: startCents > suggested ? "acima" : "abaixo",
      message: `Inicial de ${brl(startCents)} está ${startCents > suggested ? "acima" : "abaixo"} do padrão histórico de ${brl(suggested)} para ${guideResult.label}. Se foi de propósito, pode manter — o guia não bloqueia.`,
    };
  }
  if (guideResult.floorCents !== null && startCents <= guideResult.floorCents) {
    return {
      status: "abaixo",
      message: `Inicial de ${brl(startCents)} não passa de ${brl(guideResult.floorCents)}: escudo e perfilada sempre valem mais que jogador. Se foi de propósito, pode manter — o guia não bloqueia.`,
    };
  }
  return { status: "sem-padrao", message: guideResult.note };
}
