// Catalogo Gold Crumple: as mesmas 980 base do catalogo Prizm (mesmos
// codigos/nomes/selecoes), sem Extra Sticker. Fotos no bucket lot-images
// (catalogo/gold-crumple/CODIGO.webp), no acabamento Gold Crumple.
import { PRIZM_CATALOG } from "@/lib/prizm-catalog";

const GOLD_CRUMPLE_IMAGE_BASE = "https://hpfiuyzdyojnqfkdqyql.supabase.co/storage/v1/object/public/lot-images/catalogo/gold-crumple";
export interface GoldCrumpleItem { codigo: string; nome: string; selecao: string; tipo: "base"; imagem: string }
export const GOLD_CRUMPLE_CATALOG: GoldCrumpleItem[] = PRIZM_CATALOG
  .filter(i => i.tipo === "base")
  .map(i => ({ codigo: i.codigo, nome: i.nome, selecao: i.selecao, tipo: "base" as const, imagem: `${GOLD_CRUMPLE_IMAGE_BASE}/${i.codigo}.webp` }));
export const GOLD_CRUMPLE_PAGE_SIZE = 40;
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
export function searchGoldCrumple(query: string, page: number) {
  const q = norm(query.trim());
  const filtered = GOLD_CRUMPLE_CATALOG.filter(i =>
    !q || norm(`${i.codigo} ${i.nome} ${i.selecao}`).includes(q));
  const pages = Math.max(1, Math.ceil(filtered.length / GOLD_CRUMPLE_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  return { items: filtered.slice((current - 1) * GOLD_CRUMPLE_PAGE_SIZE, current * GOLD_CRUMPLE_PAGE_SIZE), total: filtered.length, page: current, pages };
}
export function goldCrumpleTitle(item: GoldCrumpleItem): string {
  return `GOLD CRUMPLE ${item.codigo} ${item.nome.toUpperCase()}`;
}
