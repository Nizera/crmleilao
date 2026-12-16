// Seletor de figurinhas para montar a imagem do lote (fundo Arena Dourada).
// Catálogo: 20 jogadores × 4 raridades, fotos já mapeadas em envelope-images.ts.
export type StickerRarity = "lilas" | "bronze" | "prata" | "dourada";
export interface StickerPlayer { key: string; name: string; short: string }
export interface StickerSelection { player: string; rarity: StickerRarity }

export const STICKER_PLAYERS: StickerPlayer[] = [
  { key: "achrafhakimi", name: "Achraf Hakimi", short: "HAKIMI" },
  { key: "alphonsodavies", name: "Alphonso Davies", short: "DAVIES" },
  { key: "christianpulisic", name: "Christian Pulisic", short: "PULISIC" },
  { key: "codygakpo", name: "Cody Gakpo", short: "GAKPO" },
  { key: "cristianoronaldo", name: "Cristiano Ronaldo", short: "CR7" },
  { key: "erlinghaaland", name: "Erling Haaland", short: "HAALAND" },
  { key: "federicovalverde", name: "Federico Valverde", short: "VALVERDE" },
  { key: "florianwirtz", name: "Florian Wirtz", short: "WIRTZ" },
  { key: "heungminson", name: "Heung-min Son", short: "SON" },
  { key: "jeremydoku", name: "Jérémy Doku", short: "DOKU" },
  { key: "judebellingham", name: "Jude Bellingham", short: "BELLINGHAM" },
  { key: "kylianmbappe", name: "Kylian Mbappé", short: "MBAPPE" },
  { key: "lamineyamal", name: "Lamine Yamal", short: "YAMAL" },
  { key: "lionelmessi", name: "Lionel Messi", short: "MESSI" },
  { key: "luisdiaz", name: "Luis Díaz", short: "DIAZ" },
  { key: "lukamodric", name: "Luka Modrić", short: "MODRIC" },
  { key: "mohamedsalah", name: "Mohamed Salah", short: "SALAH" },
  { key: "moisescaicedo", name: "Moisés Caicedo", short: "CAICEDO" },
  { key: "rauljimenez", name: "Raúl Jiménez", short: "RAUL" },
  { key: "viniciusjunior", name: "Vinícius Júnior", short: "VINI JR" },
];

export const STICKER_RARITIES: { key: StickerRarity; label: string; title: string }[] = [
  { key: "lilas", label: "Lilás", title: "LILÁS" },
  { key: "bronze", label: "Bronze", title: "BRONZE" },
  { key: "prata", label: "Prata", title: "PRATA" },
  { key: "dourada", label: "Ouro", title: "OURO" },
];

export const MAX_STICKERS_PER_LOT = 12;
export const STICKERS_PER_ROW = 4;

/** Linhas de até 4; a última linha incompleta fica centralizada (5 = 4+1). */
export function stickerRows(count: number): number[] {
  const rows: number[] = [];
  for (let left = count; left > 0; left -= STICKERS_PER_ROW) rows.push(Math.min(STICKERS_PER_ROW, left));
  return rows;
}

export interface CardRect { x: number; y: number; w: number; h: number }

/**
 * Geometria das cartas no canvas 1080×1080 (área abaixo da logo).
 * Cada linha é centralizada horizontalmente e o bloco, verticalmente.
 */
export function stickerCardRects(count: number, aspect = 0.72): CardRect[] {
  if (count < 1) return [];
  const area = { x: 70, y: 262, w: 940, h: 748 };
  const rows = stickerRows(count);
  const cols = Math.max(...rows);
  const gap = cols >= 4 ? 18 : cols === 3 ? 24 : 34;
  const rowGap = rows.length > 1 ? 22 : 0;
  const byWidth = (area.w - (cols - 1) * gap) / cols;
  const byHeight = ((area.h - (rows.length - 1) * rowGap) / rows.length) * aspect;
  const w = Math.min(byWidth, byHeight, count === 1 ? 500 : 460);
  const h = w / aspect;
  const blockH = rows.length * h + (rows.length - 1) * rowGap;
  let y = area.y + (area.h - blockH) / 2;
  const rects: CardRect[] = [];
  for (const inRow of rows) {
    const rowW = inRow * w + (inRow - 1) * gap;
    let x = area.x + (area.w - rowW) / 2;
    for (let i = 0; i < inRow; i++) { rects.push({ x, y, w, h }); x += w + gap; }
    y += h + rowGap;
  }
  return rects;
}

const GROUP_NAMES: Record<number, string> = { 2: "DUPLA", 3: "TRIO", 4: "QUARTETO", 5: "QUINTETO" };

/** Título sugerido a partir da seleção (sempre editável no formulário). */
export function suggestedLotTitle(selection: StickerSelection[]): string {
  if (!selection.length) return "";
  const short = (s: StickerSelection) => STICKER_PLAYERS.find(p => p.key === s.player)?.short ?? s.player.toUpperCase();
  const rarityTitle = (r: StickerRarity) => STICKER_RARITIES.find(x => x.key === r)?.title ?? r.toUpperCase();
  const names = selection.map(short);
  const joinNames = names.length === 1 ? names[0]
    : `${names.slice(0, -1).join(", ")} E ${names[names.length - 1]}`;
  const sameRarity = selection.every(s => s.rarity === selection[0].rarity);
  if (selection.length === 1) return `${names[0]} ${rarityTitle(selection[0].rarity)}`;
  if (sameRarity && GROUP_NAMES[selection.length])
    return `${GROUP_NAMES[selection.length]} ${rarityTitle(selection[0].rarity)} ${joinNames}`;
  if (sameRarity) return `KIT ${selection.length} ${rarityTitle(selection[0].rarity)} ${joinNames}`;
  return selection.map(s => `${short(s)} ${rarityTitle(s.rarity)}`).join(", ");
}
