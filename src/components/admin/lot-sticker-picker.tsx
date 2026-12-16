"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { Check, Search, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { envelopeImage } from "@/lib/envelope-images";
import {
  MAX_STICKERS_PER_LOT, STICKER_PLAYERS, STICKER_RARITIES, stickerCardRects,
  suggestedLotTitle, type StickerRarity, type StickerSelection,
} from "@/lib/lot-sticker-image";

const SIZE = 1080;
const GOLD = "245,183,49";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Não foi possível carregar uma figurinha do catálogo."));
    img.src = src;
  });
}

/** Recorta margens transparentes/quase brancas e devolve a carta com borda branca uniforme. */
function trimmedCard(img: HTMLImageElement): HTMLCanvasElement {
  const src = document.createElement("canvas");
  src.width = img.naturalWidth; src.height = img.naturalHeight;
  const sctx = src.getContext("2d")!;
  sctx.drawImage(img, 0, 0);
  const { data } = sctx.getImageData(0, 0, src.width, src.height);
  let minX = src.width, minY = src.height, maxX = -1, maxY = -1;
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const i = (y * src.width + x) * 4;
    if (data[i + 3] > 12 && (data[i] < 242 || data[i + 1] < 242 || data[i + 2] < 242)) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return src;
  const border = Math.round((maxX - minX) * 0.02);
  const out = document.createElement("canvas");
  out.width = maxX - minX + 1 + border * 2;
  out.height = maxY - minY + 1 + border * 2;
  const octx = out.getContext("2d")!;
  octx.fillStyle = "#fff"; octx.fillRect(0, 0, out.width, out.height);
  octx.drawImage(src, minX, minY, maxX - minX + 1, maxY - minY + 1, border, border, maxX - minX + 1, maxY - minY + 1);
  return out;
}

function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

async function drawArenaDourada(canvas: HTMLCanvasElement, selection: StickerSelection[]) {
  canvas.width = SIZE; canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  // Fundo: gradiente preto→marrom dourado, brilho central e linhas diagonais.
  const grad = ctx.createLinearGradient(0, 0, 0, SIZE);
  grad.addColorStop(0, "rgb(8,8,8)"); grad.addColorStop(1, "rgb(28,19,4)");
  ctx.fillStyle = grad; ctx.fillRect(0, 0, SIZE, SIZE);
  const glow = ctx.createRadialGradient(540, 590, 40, 540, 590, 560);
  glow.addColorStop(0, "rgba(245,160,20,0.30)"); glow.addColorStop(1, "rgba(245,160,20,0)");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.strokeStyle = `rgba(${GOLD},0.13)`; ctx.lineWidth = 2;
  for (let x = -SIZE; x < SIZE; x += 92) { ctx.beginPath(); ctx.moveTo(x, SIZE); ctx.lineTo(x + 520, 0); ctx.stroke(); }
  // Moldura dupla dourada.
  ctx.strokeStyle = `rgba(${GOLD},0.75)`; ctx.lineWidth = 3;
  roundedPath(ctx, 24, 24, SIZE - 48, SIZE - 48, 28); ctx.stroke();
  ctx.strokeStyle = `rgba(${GOLD},0.22)`; ctx.lineWidth = 1;
  roundedPath(ctx, 38, 38, SIZE - 76, SIZE - 76, 22); ctx.stroke();
  // Cabeçalho: brasão + logo oficial e filete.
  const [crest, logo] = await Promise.all([
    loadImage("/brand/crest-v2.webp"), loadImage("/brand/logo-horizontal-v2.webp"),
  ]);
  const crestH = 132, crestW = crestH * crest.naturalWidth / crest.naturalHeight;
  const logoW = 455, logoCrop = { x: 650, y: 240, w: 750, h: 275 };
  const logoH = logoW * logoCrop.h / logoCrop.w;
  const totalW = crestW + 28 + logoW, startX = (SIZE - totalW) / 2;
  ctx.drawImage(crest, startX, 28, crestW, crestH);
  ctx.drawImage(logo, logoCrop.x, logoCrop.y, logoCrop.w, logoCrop.h, startX + crestW + 28, 48, logoW, logoH);
  ctx.strokeStyle = `rgba(${GOLD},0.59)`; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(92, 228); ctx.lineTo(988, 228); ctx.stroke();
  ctx.strokeStyle = "rgb(255,214,92)"; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(470, 228); ctx.lineTo(610, 228); ctx.stroke();
  // Cartas em linhas de até 4, última linha centralizada.
  const cards = await Promise.all(selection.map(async s => {
    const url = envelopeImage(s.player, s.rarity);
    if (!url) throw new Error("Figurinha sem foto no catálogo.");
    return trimmedCard(await loadImage(url));
  }));
  const aspect = cards[0] ? cards[0].width / cards[0].height : 0.72;
  const rects = stickerCardRects(selection.length, aspect);
  rects.forEach((r, i) => {
    const radius = Math.max(10, r.w * 0.045);
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.65)"; ctx.shadowBlur = 32; ctx.shadowOffsetY = 14;
    roundedPath(ctx, r.x, r.y, r.w, r.h, radius);
    ctx.fillStyle = "#000"; ctx.fill();
    ctx.restore();
    ctx.save();
    roundedPath(ctx, r.x, r.y, r.w, r.h, radius); ctx.clip();
    ctx.drawImage(cards[i], r.x, r.y, r.w, r.h);
    ctx.restore();
    ctx.strokeStyle = `rgba(${GOLD},0.82)`; ctx.lineWidth = 3;
    roundedPath(ctx, r.x - 2, r.y - 2, r.w + 3, r.h + 3, radius + 2); ctx.stroke();
  });
}

export function LotStickerPicker({ onUse, onClose }: {
  onUse: (image: Blob, suggestedTitle: string) => void;
  onClose: () => void;
}) {
  const [selection, setSelection] = useState<StickerSelection[]>([]);
  const [query, setQuery] = useState("");
  const [rarityFilter, setRarityFilter] = useState<StickerRarity | "todas">("todas");
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const catalog = useMemo(() => STICKER_PLAYERS.flatMap(player =>
    STICKER_RARITIES.map(rarity => ({ player, rarity }))), []);
  const visible = catalog.filter(({ player, rarity }) =>
    (rarityFilter === "todas" || rarity.key === rarityFilter) &&
    player.name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .includes(query.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")));
  const orderOf = (player: string, rarity: StickerRarity) =>
    selection.findIndex(s => s.player === player && s.rarity === rarity);

  function toggle(player: string, rarity: StickerRarity) {
    setError("");
    setSelection(current => {
      const at = current.findIndex(s => s.player === player && s.rarity === rarity);
      if (at >= 0) return current.filter((_, i) => i !== at);
      if (current.length >= MAX_STICKERS_PER_LOT) {
        setError(`Máximo de ${MAX_STICKERS_PER_LOT} figurinhas por lote.`);
        return current;
      }
      return [...current, { player, rarity }];
    });
  }

  const render = useCallback(async () => {
    if (!canvasRef.current) return;
    try { await drawArenaDourada(canvasRef.current, selection); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Falha ao montar a imagem."); }
  }, [selection]);

  // Canvas é sistema externo: redesenha a prévia a cada seleção.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void render(); }, [render]);

  async function use() {
    if (!selection.length || !canvasRef.current) return;
    await render();
    canvasRef.current.toBlob(blob => {
      if (blob) onUse(blob, suggestedLotTitle(selection));
      else setError("Não foi possível gerar a imagem.");
    }, "image/jpeg", 0.9);
  }

  return <section aria-label="Montar imagem com figurinhas" className="grid gap-4 rounded-xl border-2 border-amber-500/50 bg-card p-4">
    <div className="flex items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 font-semibold"><Sparkles className="size-4 text-amber-500" />Montar com figurinhas — Arena Dourada</h3>
      <Button size="icon" variant="ghost" aria-label="Fechar seletor de figurinhas" onClick={onClose}><X className="size-4" /></Button>
    </div>
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <div className="grid content-start gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input aria-label="Buscar jogador" placeholder="Buscar jogador…" value={query}
              onChange={e => setQuery(e.target.value)} className="pl-9" />
          </label>
          {[{ key: "todas" as const, label: "Todas" }, ...STICKER_RARITIES].map(r =>
            <Button key={r.key} size="sm" variant={rarityFilter === r.key ? "default" : "outline"}
              onClick={() => setRarityFilter(r.key)}>{r.label}</Button>)}
        </div>
        <p className="text-xs text-muted-foreground">
          Toque nas figurinhas na ordem do lote ({selection.length}/{MAX_STICKERS_PER_LOT}).
          Linhas de até 4; a última linha fica centralizada.
        </p>
        <div className="grid max-h-96 grid-cols-4 gap-2 overflow-y-auto pr-1 sm:grid-cols-5">
          {visible.map(({ player, rarity }) => {
            const order = orderOf(player.key, rarity.key);
            const url = envelopeImage(player.key, rarity.key);
            return <button key={`${player.key}:${rarity.key}`} type="button"
              aria-pressed={order >= 0}
              aria-label={`${player.name} ${rarity.label}${order >= 0 ? `, posição ${order + 1}` : ""}`}
              onClick={() => toggle(player.key, rarity.key)}
              className={`relative grid gap-1 rounded-lg border p-1.5 text-left transition ${order >= 0 ? "border-amber-500 ring-2 ring-amber-500/40" : "hover:border-amber-500/60"}`}>
              {url && <Image unoptimized width={120} height={160} loading="lazy" src={url}
                alt="" className="h-24 w-full rounded bg-muted object-contain" />}
              <span className="truncate text-[11px] font-medium leading-tight">{player.name}</span>
              <span className="text-[11px] leading-tight text-muted-foreground">{rarity.label}</span>
              {order >= 0 && <span className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-full bg-amber-500 text-xs font-bold text-black">{order + 1}</span>}
            </button>;
          })}
          {!visible.length && <p className="col-span-full py-8 text-center text-sm text-muted-foreground">Nenhuma figurinha encontrada.</p>}
        </div>
      </div>
      <div className="grid content-start gap-3">
        <canvas ref={canvasRef} width={SIZE} height={SIZE} aria-label="Prévia da imagem do lote"
          className="aspect-square w-full rounded-xl border bg-black object-contain" />
        {selection.length > 0
          ? <p className="text-sm"><span className="text-muted-foreground">Título sugerido:</span> <strong>{suggestedLotTitle(selection)}</strong></p>
          : <p className="text-sm text-muted-foreground">Escolha ao menos uma figurinha para gerar a imagem.</p>}
        <div className="flex gap-2">
          <Button disabled={!selection.length} onClick={() => void use()}>
            <Check className="size-4" />Usar esta imagem
          </Button>
          {selection.length > 0 && <Button variant="outline" onClick={() => setSelection([])}>Limpar</Button>}
        </div>
      </div>
    </div>
    {error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
  </section>;
}
