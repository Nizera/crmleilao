"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";

import { adjustCatalogStock, adjustStock, deleteCatalogItem, resolveCatalogAlertAction, updateCatalogItem, updateCatalogPackaging } from "@/app/actions/stock";
import { Button } from "@/components/ui/button";
import { DateBR } from "@/components/ui/date-br";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import type { CatalogAlertRow, CatalogFormato, CatalogMovementRow, CatalogStockPage, CatalogStockRow, MovedLotBoxPage, StockMovementPage } from "@/lib/dal";
import {
  COLOR_DOT,
  COLOR_LABELS,
  STICKER_COLORS,
  STOCK_MOVE_LABELS,
  type StockItem,
} from "@/lib/stock";

/** Alerta com id/status para o botão de resolver (campos podem vir do DAL). */
type CatalogAlertViewRow = CatalogAlertRow & {
  id?: string | number | null;
  status?: string | null;
  aberto?: boolean | null;
  resolvido_em?: string | null;
};

type Props = {
  stock: StockItem[];
  movements: StockMovementPage;
  movedLots: MovedLotBoxPage;
  catalog: CatalogStockPage;
  catalogAlerts?: CatalogAlertViewRow[];
  catalogMovements?: CatalogMovementRow[];
  catalogQuery?: string;
  catalogTipo?: string;
  catalogFormato?: CatalogFormato;
  /** Aba inicial, vinda da URL (?t=) para a paginação não voltar ao topo. */
  tab?: string;
};

type MatrixRow = {
  player_id: string;
  name: string;
  country: string;
  cells: Partial<Record<string, StockItem>>;
};

function PackagingForm({ row, pending, startTransition }: { row: CatalogStockRow; pending: boolean; startTransition: (fn: () => Promise<void>) => void }) {
  const num = (v: number | null) => v === null ? "" : String(v).replace(".", ",");
  return (
    <form action={(fd) => startTransition(async () => {
      const r = await updateCatalogPackaging(fd);
      if (!r.ok) toast.error(r.error); else toast.success(`Embalagem de ${r.data.codigo} salva. Ela pré-preenche a etiqueta.`);
    })} className="grid gap-1.5">
      <input type="hidden" name="catalogo_id" value={row.id} />
      <div className="grid grid-cols-4 gap-1">
        <Input name="peso_kg" inputMode="decimal" placeholder="kg" defaultValue={num(row.peso_kg)} className="h-8 px-1.5 text-xs" aria-label={`Peso kg ${row.codigo}`} title="Peso (kg)" />
        <Input name="altura_cm" inputMode="decimal" placeholder="alt cm" defaultValue={num(row.altura_cm)} className="h-8 px-1.5 text-xs" aria-label={`Altura cm ${row.codigo}`} title="Altura (cm)" />
        <Input name="largura_cm" inputMode="decimal" placeholder="larg cm" defaultValue={num(row.largura_cm)} className="h-8 px-1.5 text-xs" aria-label={`Largura cm ${row.codigo}`} title="Largura (cm)" />
        <Input name="comprimento_cm" inputMode="decimal" placeholder="comp cm" defaultValue={num(row.comprimento_cm)} className="h-8 px-1.5 text-xs" aria-label={`Comprimento cm ${row.codigo}`} title="Comprimento (cm)" />
      </div>
      <div className="flex gap-1">
        <Input name="caixa_indicada" placeholder="Caixa indicada (ex.: caixa álbum)" defaultValue={row.caixa_indicada ?? ""} className="h-8 text-xs" aria-label={`Caixa indicada ${row.codigo}`} />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>Salvar</Button>
      </div>
    </form>
  );
}

function CatalogItemActions({ row, pending, startTransition }: { row: CatalogStockRow; pending: boolean; startTransition: (fn: () => Promise<void>) => void }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const num = (v: number | null) => v === null ? "" : String(v).replace(".", ",");
  const preco = row.preco_cents === null ? "" : (row.preco_cents / 100).toFixed(2).replace(".", ",");
  return (
    <div className="grid gap-2">
      <div className="flex gap-1">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { setEditing(!editing); setConfirming(false); }}>
          {editing ? "Fechar edição" : "Editar"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending}
          className="text-destructive hover:text-destructive"
          onClick={() => { setConfirming(!confirming); setEditing(false); }}>
          Excluir
        </Button>
      </div>
      {confirming && (
        <form action={(fd) => startTransition(async () => {
          const r = await deleteCatalogItem(fd);
          if (!r.ok) { toast.error(r.error); return; }
          setConfirming(false);
          router.refresh();
          toast.success(r.data.archived
            ? `${r.data.codigo} arquivado (${r.data.reason}). Ele some das buscas, sem apagar lotes nem histórico.`
            : `${r.data.codigo} excluído.`);
        })} className="grid gap-2 rounded-md border border-destructive/40 p-2">
          <input type="hidden" name="catalogo_id" value={row.id} />
          <p className="text-xs">
            Excluir <strong>{row.nome}</strong> ({row.codigo})? Se tiver saldo ou vínculo em programação,
            ele será arquivado em vez de apagado, para não quebrar lotes nem histórico.
          </p>
          <div className="flex gap-1">
            <Button type="submit" size="sm" variant="destructive" disabled={pending}>Confirmar exclusão</Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Cancelar</Button>
          </div>
        </form>
      )}
      {editing && (
        <form action={(fd) => startTransition(async () => {
          const r = await updateCatalogItem(fd);
          if (!r.ok) { toast.error(r.error); return; }
          setEditing(false);
          toast.success(`Item ${r.data.codigo} atualizado.`);
        })} className="grid gap-2 rounded-md border p-2">
          <input type="hidden" name="catalogo_id" value={row.id} />
          <div className="grid gap-1">
            <Label htmlFor={`nome-${row.id}`}>Nome</Label>
            <Input id={`nome-${row.id}`} name="nome" defaultValue={row.nome} required maxLength={160} className="h-8 text-xs" />
          </div>
          <div className="grid grid-cols-2 gap-1">
            <div className="grid gap-1">
              <Label htmlFor={`preco-${row.id}`}>Inicial ref. (R$)</Label>
              <Input id={`preco-${row.id}`} name="preco" inputMode="decimal" placeholder="45,90" defaultValue={preco} className="h-8 text-xs" />
            </div>
            <div className="grid gap-1">
              <Label htmlFor={`foto-${row.id}`}>Trocar foto</Label>
              <Input id={`foto-${row.id}`} name="foto" type="file" accept="image/jpeg,image/png,image/webp" className="h-8 text-xs" />
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1">
            <Input name="peso_kg" inputMode="decimal" placeholder="kg" defaultValue={num(row.peso_kg)} className="h-8 px-1.5 text-xs" aria-label={`Peso kg ${row.codigo}`} title="Peso (kg)" />
            <Input name="altura_cm" inputMode="decimal" placeholder="alt cm" defaultValue={num(row.altura_cm)} className="h-8 px-1.5 text-xs" aria-label={`Altura cm ${row.codigo}`} title="Altura (cm)" />
            <Input name="largura_cm" inputMode="decimal" placeholder="larg cm" defaultValue={num(row.largura_cm)} className="h-8 px-1.5 text-xs" aria-label={`Largura cm ${row.codigo}`} title="Largura (cm)" />
            <Input name="comprimento_cm" inputMode="decimal" placeholder="comp cm" defaultValue={num(row.comprimento_cm)} className="h-8 px-1.5 text-xs" aria-label={`Comprimento cm ${row.codigo}`} title="Comprimento (cm)" />
          </div>
          <Input name="caixa_indicada" placeholder="Caixa indicada (ex.: caixa álbum)" defaultValue={row.caixa_indicada ?? ""} className="h-8 text-xs" aria-label={`Caixa indicada ${row.codigo}`} />
          <div className="flex gap-1">
            <Button type="submit" size="sm" disabled={pending}>Salvar item</Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>Cancelar</Button>
          </div>
        </form>
      )}
    </div>
  );
}

const CATALOG_MOVE_LABELS: Record<string, string> = {
  comprometida_arremate: "Arrematado, aguardando pagamento",
  baixa_pagamento: "Baixa no pagamento",
  inicio_quarentena: "Quarentena de 48h (cancelado sem pagar)",
  fim_quarentena: "Quarentena vencida, voltou para disponível",
  recuperada: "Lote recuperado dentro do prazo",
  estorno_quarentena: "Estorno antes da postagem, quarentena",
  estorno_postado: "Estorno de lote já postado (não voltou)",
  reversao_pagamento: "Pagamento revertido",
  liberada_sem_arremate: "Encerrado sem arrematante, liberado",
  liberada_exclusao_lote: "Lote do cliente excluído, liberado",
  ajuste_manual: "Ajuste manual de saldo",
  transicao_retroativa: "Transição para quarentena (retroativo)",
};

function CatalogAlertsAndMovements({ alerts, movements }: { alerts: CatalogAlertViewRow[]; movements: CatalogMovementRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (!alerts.length && !movements.length) return null;
  return (
    <div className="grid gap-4">
      {alerts.length > 0 && (
        <section className="grid gap-2 rounded-md border border-amber-500/50 bg-amber-50/60 p-3 dark:bg-amber-950/20" aria-label="Alertas do estoque">
          <h3 className="text-sm font-semibold">Alertas do estoque ({alerts.length})</h3>
          <ul className="grid gap-1.5 text-sm">
            {alerts.map((a, i) => {
              const aberto = a.aberto ?? (!a.resolvido_em && (!a.status || ["aberto", "open", "pendente"].includes(a.status.toLowerCase())));
              return (
                <li key={a.id ?? i} className="flex flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0 flex-1 break-words">
                    <strong>{a.codigo ?? "Item"}{a.nome ? ` — ${a.nome}` : ""}</strong>
                    {a.cliente ? ` · ${a.cliente}` : ""}: {a.detalhe}
                    {a.vence_em ? <> Vence em <DateBR time value={a.vence_em} />.</> : null}
                  </span>
                  {aberto && a.id != null && (
                    <form action={(fd) => startTransition(async () => {
                      const r = await resolveCatalogAlertAction(fd);
                      if (!r.ok) { toast.error(r.error); return; }
                      router.refresh();
                      toast.success("Alerta resolvido.");
                    })} className="shrink-0">
                      <input type="hidden" name="alerta_id" value={a.id} />
                      <input type="hidden" name="id" value={a.id} />
                      <Button type="submit" size="sm" variant="outline" disabled={pending}>Resolver alerta</Button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {movements.length > 0 && (
        <section className="grid gap-2" aria-label="Movimentações do catálogo">
          <h3 className="text-sm font-semibold">Movimentações do catálogo (últimas {movements.length})</h3>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Quando</TableHead><TableHead>Item</TableHead><TableHead>Movimento</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {movements.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="max-w-24 whitespace-normal text-muted-foreground">
                      <DateBR time value={m.created_at} />
                      <span className="block break-words text-xs">{m.actor ?? "sistema"}</span>
                    </TableCell>
                    <TableCell className="max-w-28 whitespace-normal break-words font-medium">{m.codigo ?? "—"}{m.nome ? <span className="block text-xs font-normal text-muted-foreground">{m.nome}</span> : null}</TableCell>
                    <TableCell className="min-w-36 whitespace-normal break-words">{CATALOG_MOVE_LABELS[m.tipo] ?? m.tipo}
                      {typeof m.detalhe?.motivo === "string" && m.detalhe.motivo ? <span className="block text-xs text-muted-foreground">{String(m.detalhe.motivo)}</span> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}

export function StockView({ stock, movements, movedLots, catalog, catalogQuery = "", catalogTipo = "", catalogFormato = "prizm", tab = "saldo", catalogAlerts = [], catalogMovements = [] }: Props) {
  const isGold = catalogFormato === "gold_crumple";
  const isVariedades = catalogFormato === "legends";
  const catalogTab = isGold ? "catalogo-gold" : isVariedades ? "variedades" : "catalogo";
  const [selected, setSelected] = useState<StockItem | null>(null);
  const [pending, startTransition] = useTransition();

  const rows = useMemo<MatrixRow[]>(() => {
    const map = new Map<string, MatrixRow>();
    for (const item of stock) {
      const player = item.player;
      if (!player) continue;
      let row = map.get(item.player_id);
      if (!row) {
        row = {
          player_id: item.player_id,
          name: player.name,
          country: player.country,
          cells: {},
        };
        map.set(item.player_id, row);
      }
      row.cells[item.color] = item;
    }
    return [...map.values()];
  }, [stock]);

  const totals = useMemo(() => {
    let units = 0;
    let negatives = 0;
    for (const item of stock) {
      units += item.qty_on_hand;
      if (item.qty_on_hand < 0) negatives += 1;
    }
    return { units, negatives, skus: stock.length };
  }, [stock]);

  const applyAdjust = (formData: FormData) => {
    startTransition(async () => {
      const result = await adjustStock(formData);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Saldo atualizado: ${result.data.qty_on_hand} unidade(s).`,
      );
      setSelected(null);
    });
  };

  const activeTab = ["movimentos", "caixas", "catalogo", "catalogo-gold", "variedades"].includes(tab) ? tab : "saldo";

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 md:gap-8 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Estoque</h2>
          <p className="text-sm text-muted-foreground">
            20 jogadores × 4 cores. A baixa acontece no pagamento; lote cancelado sem pagar fica em quarentena de 48h para o cliente recuperar.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="rounded-md border px-2 py-1 tabular-nums">
            {totals.skus} SKUs
          </span>
          <span className="rounded-md border px-2 py-1 tabular-nums">
            {totals.units} un. em estoque
          </span>
          {totals.negatives > 0 && (
            <span className="rounded-md border border-destructive/40 px-2 py-1 tabular-nums text-destructive">
              {totals.negatives} negativo(s)
            </span>
          )}
        </div>
      </div>

      <Tabs key={activeTab} defaultValue={activeTab}>
        <TabsList className="flex h-auto! w-full max-w-full flex-wrap justify-start gap-1 md:w-fit md:flex-nowrap">
          <TabsTrigger value="saldo">Saldo</TabsTrigger>
          <TabsTrigger value="movimentos">
            Movimentações ({movements.total})
          </TabsTrigger>
          <TabsTrigger value="caixas">Caixas ({movedLots.total})</TabsTrigger>
          <TabsTrigger value="catalogo" asChild><Link href="?t=catalogo&formato=prizm">Catálogo Prizm</Link></TabsTrigger>
          <TabsTrigger value="catalogo-gold" asChild><Link href="?t=catalogo-gold&formato=gold_crumple">Catálogo Gold Crumple</Link></TabsTrigger>
          <TabsTrigger value="variedades" asChild><Link href="?t=variedades&formato=legends">Variedades</Link></TabsTrigger>
        </TabsList>

        <TabsContent value="saldo" className="flex flex-col gap-4 pt-4">
          {selected && (
            <form
              action={applyAdjust}
              className="flex flex-col gap-3 rounded-lg border p-4"
            >
              <input
                type="hidden"
                name="stock_item_id"
                value={selected.id}
              />
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-medium">
                  Ajustar {selected.player?.name} ·{" "}
                  {COLOR_LABELS[selected.color]}
                </p>
                <span className="text-xs text-muted-foreground">
                  saldo atual{" "}
                  <span
                    className={
                      selected.qty_on_hand < 0
                        ? "font-semibold text-destructive"
                        : "font-medium text-foreground"
                    }
                  >
                    {selected.qty_on_hand}
                  </span>
                </span>
              </div>

              <div className="grid gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
                <div className="grid gap-1.5">
                  <Label htmlFor="adjust-qty">Quantidade</Label>
                  <Input
                    id="adjust-qty"
                    name="qty"
                    inputMode="numeric"
                    required
                    autoFocus
                    placeholder="+10 ou -3"
                    disabled={pending}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="adjust-note">Nota (opcional)</Label>
                  <Input
                    id="adjust-note"
                    name="note"
                    placeholder="Ex.: entrada da compra de 10/10"
                    disabled={pending}
                  />
                </div>
                <div className="flex gap-2">
                  <Button type="submit" disabled={pending}>
                    {pending ? "Aplicando…" : "Aplicar"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setSelected(null)}
                    disabled={pending}
                  >
                    Cancelar
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                A quantidade é um <strong>delta</strong>: soma no saldo atual.
                Negativo subtrai. Tudo entra no histórico.
              </p>
            </form>
          )}

          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Jogador</TableHead>
                  <TableHead>País</TableHead>
                  {STICKER_COLORS.map((color) => (
                    <TableHead key={color} className="text-right">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className={`size-2 rounded-full ${COLOR_DOT[color]}`}
                          aria-hidden
                        />
                        {COLOR_LABELS[color]}
                      </span>
                    </TableHead>
                  ))}
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const rowTotal = STICKER_COLORS.reduce(
                    (sum, color) => sum + (row.cells[color]?.qty_on_hand ?? 0),
                    0,
                  );
                  return (
                    <TableRow key={row.player_id}>
                      <TableCell className="font-medium">{row.name}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {row.country}
                      </TableCell>
                      {STICKER_COLORS.map((color) => {
                        const item = row.cells[color];
                        const qty = item?.qty_on_hand ?? 0;
                        return (
                          <TableCell key={color} className="text-right">
                            <button
                              type="button"
                              onClick={() => item && setSelected(item)}
                              disabled={!item}
                              className={`min-w-10 rounded-md px-2 py-1 tabular-nums transition hover:bg-accent ${
                                qty < 0 ? "font-semibold text-destructive" : ""
                              } ${selected?.id === item?.id ? "bg-accent" : ""}`}
                              title={`${row.name} · ${COLOR_LABELS[color]} — saldo ${qty}`}
                            >
                              {qty}
                            </button>
                          </TableCell>
                        );
                      })}
                      <TableCell className="text-right font-medium tabular-nums">
                        {rowTotal}
                      </TableCell>
                    </TableRow>
                  );
                })}

                {rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={8} className="h-32 text-center">
                      <span className="text-muted-foreground">
                        Catálogo vazio — aplique a migração
                        0003_stock.sql para semear os 80 SKUs.
                      </span>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <p className="text-xs text-muted-foreground">
            Clique em um saldo para ajustar. O estoque pode ficar negativo —
            corrija pelo ajuste quando a contagem real entrar.
          </p>
        </TabsContent>

        <TabsContent value="movimentos" className="pt-4">
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Item</TableHead>
                  <TableHead className="text-right">Δ</TableHead>
                  <TableHead>Motivo</TableHead>
                  <TableHead>Nota</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {movements.rows.map((movement) => (
                  <TableRow key={movement.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      <DateBR time value={movement.created_at} />
                    </TableCell>
                    <TableCell>
                      {movement.stock_item?.player?.name ?? "—"}
                      {movement.stock_item ? (
                        <span className="text-muted-foreground">
                          {" "}
                          · {COLOR_LABELS[movement.stock_item.color]}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell
                      className={`text-right font-medium tabular-nums ${
                        movement.delta < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      {movement.delta > 0 ? `+${movement.delta}` : movement.delta}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {STOCK_MOVE_LABELS[movement.kind] ?? movement.kind}
                    </TableCell>
                    <TableCell className="max-w-64 truncate text-muted-foreground">
                      {movement.note ?? (movement.lot_id ? "lote" : "—")}
                    </TableCell>
                  </TableRow>
                ))}

                {movements.rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="h-28 text-center">
                      <span className="text-muted-foreground">
                        Nenhuma movimentação ainda.
                      </span>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          {movements.total > movements.pageSize && (
            <div className="flex items-center justify-between pt-3 text-sm text-muted-foreground">
              <span>
                Página {movements.page} de{" "}
                {Math.max(
                  1,
                  Math.ceil(movements.total / movements.pageSize),
                )}
              </span>
              <div className="flex gap-2">
                {movements.page > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`?p=${movements.page - 1}&t=movimentos`}>
                      <ChevronLeft />
                      Anterior
                    </Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    <ChevronLeft />
                    Anterior
                  </Button>
                )}

                {movements.page * movements.pageSize < movements.total ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`?p=${movements.page + 1}&t=movimentos`}>
                      Próxima
                      <ChevronRight />
                    </Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    Próxima
                    <ChevronRight />
                  </Button>
                )}
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="caixas" className="pt-4">
          <p className="mb-3 text-sm text-muted-foreground">Lotes movimentados para a caixa do cliente, aguardando envio.</p>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow><TableHead>Movimentado</TableHead><TableHead>Cliente</TableHead><TableHead>Lote</TableHead><TableHead>Itens na caixa</TableHead></TableRow></TableHeader>
              <TableBody>
                {movedLots.rows.map((lot) => (
                  <TableRow key={lot.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground"><DateBR time value={lot.moved_at} /></TableCell>
                    <TableCell>{lot.customer?.name ?? "Sem nome"}<span className="block text-xs text-muted-foreground">{lot.customer?.phone_e164}</span></TableCell>
                    <TableCell><span className="font-mono font-semibold">{lot.code}</span><span className="block text-xs text-muted-foreground">{lot.title}</span></TableCell>
                    <TableCell>{lot.items.filter((item) => item.applied).length ? lot.items.filter((item) => item.applied).map((item, i) => <span key={`${lot.id}-${i}`} className="mr-1 inline-block rounded border px-2 py-1 text-xs">{item.qty} × {item.player?.name ?? "Item"} · {item.color}</span>) : <span className="text-muted-foreground">Sem itens de estoque</span>}</TableCell>
                  </TableRow>
                ))}
                {movedLots.rows.length === 0 && <TableRow><TableCell colSpan={4} className="h-28 text-center text-muted-foreground">Nenhum lote movimentado aguardando envio.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
          {movedLots.total > movedLots.pageSize && (
            <div className="flex items-center justify-between pt-3 text-sm text-muted-foreground">
              <span>
                Página {movedLots.page} de {Math.ceil(movedLots.total / movedLots.pageSize)}
              </span>
              <div className="flex gap-2">
                {movedLots.page > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`?t=caixas&bp=${movedLots.page - 1}`}><ChevronLeft />Anterior</Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled><ChevronLeft />Anterior</Button>
                )}
                {movedLots.page * movedLots.pageSize < movedLots.total ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`?t=caixas&bp=${movedLots.page + 1}`}>Próxima<ChevronRight /></Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>Próxima<ChevronRight /></Button>
                )}
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="variedades" className="flex flex-col gap-4 pt-4">
          <p className="text-sm text-muted-foreground">
            Variedades: álbuns, pacotes, kits e outros produtos já leiloados. Monte o lote na Programação com foto, título e inicial de referência preenchidos. Item sem saldo lançado monta lote sem reserva; ao lançar saldo, a programação passa a reservar.
          </p>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="t" value="variedades" />
            <input type="hidden" name="formato" value="legends" />
            <div className="grid gap-1.5">
              <Label htmlFor="variedades-q">Buscar</Label>
              <Input id="variedades-q" name="q" defaultValue={catalogQuery} placeholder="álbum, pacotinhos, kit…" className="w-64" />
            </div>
            <Button type="submit" variant="outline">Buscar</Button>
            <span className="text-sm text-muted-foreground">{catalog.total} itens</span>
          </form>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {catalog.rows.map((row) => (
              <div key={row.id} className="flex flex-col gap-2 rounded-lg border p-3">
                {row.imagem_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={row.imagem_url} alt={row.nome} className="aspect-square w-full rounded-md object-cover" loading="lazy" />
                ) : (
                  <div className="flex aspect-square w-full items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">Sem foto</div>
                )}
                <p className="text-sm font-medium leading-tight">{row.nome}</p>
                <p className="text-xs text-muted-foreground">
                  {row.codigo} · Inicial ref.: {row.preco_cents ? `R$ ${(row.preco_cents / 100).toFixed(2).replace(".", ",")}` : "a definir"}
                </p>
                <p className="text-xs text-muted-foreground">Saldo: {row.qty_on_hand} un.{row.controlado ? ` · reservado ${row.qty_reservado} · aguardando pgto ${row.qty_comprometido} · quarentena ${row.qty_quarentena} · disponível ${row.qty_disponivel}` : " · sem saldo lançado (monta lote sem reserva)"} · Peso (kg) e medidas da caixa (cm):</p>
                <PackagingForm row={row} pending={pending} startTransition={startTransition} />
                <CatalogItemActions row={row} pending={pending} startTransition={startTransition} />
                <Button asChild size="sm" variant="outline" className="mt-auto">
                  <Link href={`/admin/programacao/novo?catalogo=${row.codigo}&formato=legends`}>Montar lote</Link>
                </Button>
              </div>
            ))}
            {catalog.rows.length === 0 && (
              <p className="col-span-full h-28 content-center text-center text-muted-foreground">Nenhum item — confira a busca.</p>
            )}
          </div>
        </TabsContent>

        {!isVariedades && (
        <TabsContent value={catalogTab} className="flex flex-col gap-4 pt-4">
          <p className="text-sm text-muted-foreground">
            {isGold
              ? "Gold Crumple: 980 base. Busque por código (ex.: SCO10), nome ou seleção, ajuste o saldo e monte o lote na Programação. Ao salvar a programação, o lote reserva o saldo do item: a mesma unidade não entra em outro lote. A baixa é no pagamento; lote cancelado sem pagar fica em quarentena de 48h para o cliente recuperar, sem voltar para disponível."
              : "Prizm: 980 base + 20 Extra Sticker. Busque por código (ex.: SCO10), nome ou seleção, ajuste o saldo e monte o lote na Programação. Ao salvar a programação, o lote reserva o saldo do item: a mesma unidade não entra em outro lote. A baixa é no pagamento; lote cancelado sem pagar fica em quarentena de 48h para o cliente recuperar, sem voltar para disponível."}
          </p>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="t" value={catalogTab} />
            <input type="hidden" name="formato" value={catalogFormato} />
            <div className="grid gap-1.5">
              <Label htmlFor="catalog-q">Buscar</Label>
              <Input id="catalog-q" name="q" defaultValue={catalogQuery} placeholder="SCO10, Messi, Scotland…" className="w-64" />
            </div>
            {!isGold && <div className="grid gap-1.5">
              <Label htmlFor="catalog-tipo">Tipo</Label>
              <select id="catalog-tipo" name="tipo" defaultValue={catalogTipo}
                className="h-9 rounded-md border bg-background px-2 text-sm">
                <option value="">Todas</option>
                <option value="base">Base 980</option>
                <option value="extra">Extra 20</option>
              </select>
            </div>}
            <Button type="submit" variant="outline">Buscar</Button>
            <span className="text-sm text-muted-foreground">{catalog.total} itens</span>
          </form>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Item</TableHead>
                <TableHead className="min-w-32 whitespace-normal text-right">Saldo · Reservado · Aguardando · Quarentena · Disponível</TableHead>
                <TableHead>Seleção</TableHead><TableHead>Tipo</TableHead>
                <TableHead>Ajustar (delta)</TableHead><TableHead>Embalagem (kg/cm)</TableHead><TableHead>Ações</TableHead><TableHead>Lote</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {catalog.rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="max-w-40 whitespace-normal break-words">
                      <span className="block font-mono text-xs font-semibold text-muted-foreground">{row.codigo}</span>
                      <span className="block font-medium">{row.nome}</span>
                    </TableCell>
                    <TableCell className="min-w-32 whitespace-normal text-right font-medium tabular-nums">
                      {row.qty_on_hand}
                      {row.controlado
                        ? (
                          <span className="grid text-xs font-normal text-muted-foreground">
                            <span>reservado {row.qty_reservado}</span>
                            <span>aguardando pgto {row.qty_comprometido}</span>
                            <span>quarentena {row.qty_quarentena}</span>
                            <span>disponível {row.qty_disponivel}</span>
                          </span>
                        )
                        : <span className="block text-xs font-normal text-muted-foreground">sem saldo lançado</span>}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{row.selecao}</TableCell>
                    <TableCell className="text-muted-foreground">{row.tipo === "extra" ? "Extra" : "Base"}</TableCell>
                    <TableCell>
                      <form action={(fd) => startTransition(async () => {
                        const r = await adjustCatalogStock(fd);
                        if (!r.ok) toast.error(r.error); else toast.success(`Saldo ${row.codigo}: ${r.data.qty_on_hand} un.`);
                      })} className="flex gap-1">
                        <input type="hidden" name="catalogo_id" value={row.id} />
                        <Input name="qty" inputMode="numeric" placeholder="+1" className="h-8 w-20" aria-label={`Ajustar saldo ${row.codigo}`} />
                        <Button type="submit" size="sm" variant="outline" disabled={pending}>Aplicar</Button>
                      </form>
                    </TableCell>
                    <TableCell className="min-w-56">
                      <PackagingForm row={row} pending={pending} startTransition={startTransition} />
                    </TableCell>
                    <TableCell className="min-w-56">
                      <CatalogItemActions row={row} pending={pending} startTransition={startTransition} />
                    </TableCell>
                    <TableCell>
                      <Button asChild size="sm" variant="ghost">
                        <Link href={`/admin/programacao/novo?catalogo=${row.codigo}&formato=${catalogFormato}`}>Montar lote</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {catalog.rows.length === 0 && (
                  <TableRow><TableCell colSpan={8} className="h-28 text-center text-muted-foreground">
                    Nenhum item — confira a busca ou a migração do catálogo{isGold ? " Gold Crumple (20261217190000)" : ""}.
                  </TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          {catalog.total > catalog.pageSize && (
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <span>Página {catalog.page} de {Math.ceil(catalog.total / catalog.pageSize)}</span>
              <div className="flex gap-2">
                {catalog.page > 1
                  ? <Button asChild variant="outline" size="sm"><Link href={`?t=${catalogTab}&formato=${catalogFormato}&q=${encodeURIComponent(catalogQuery)}&tipo=${catalogTipo}&cp=${catalog.page - 1}`}><ChevronLeft />Anterior</Link></Button>
                  : <Button variant="outline" size="sm" disabled><ChevronLeft />Anterior</Button>}
                {catalog.page * catalog.pageSize < catalog.total
                  ? <Button asChild variant="outline" size="sm"><Link href={`?t=${catalogTab}&formato=${catalogFormato}&q=${encodeURIComponent(catalogQuery)}&tipo=${catalogTipo}&cp=${catalog.page + 1}`}>Próxima<ChevronRight /></Link></Button>
                  : <Button variant="outline" size="sm" disabled>Próxima<ChevronRight /></Button>}
              </div>
            </div>
          )}
          <CatalogAlertsAndMovements alerts={catalogAlerts} movements={catalogMovements} />
        </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
