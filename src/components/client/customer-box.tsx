"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Package, RefreshCw, Search, Truck } from "lucide-react";
import type { BoxItem, BoxShipment } from "@/lib/customer-box-server";
import { formatDateBR } from "@/lib/lots";
import { Button } from "@/components/ui/button";

type Filter = "receber" | "transporte" | "entregues";
const filters: { key: Filter; label: string }[] = [
  { key: "receber", label: "A receber" },
  { key: "transporte", label: "Em transporte" },
  { key: "entregues", label: "Entregues" },
];
const statusLabels: Record<string, string> = {
  pending: "Etiqueta pendente de liberação",
  released: "Etiqueta emitida · aguardando postagem",
  posted: "Enviado · em transporte",
  delivered: "Entregue",
};

export function CustomerBox({ items, shipments }: { items: BoxItem[]; shipments: BoxShipment[] }) {
  const [filter, setFilter] = useState<Filter>("receber");
  const [search, setSearch] = useState("");
  const [refreshing, startRefresh] = useTransition();
  const router = useRouter();
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") startRefresh(() => router.refresh());
    };
    const timer = window.setInterval(refresh, 120_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [router]);
  const shipmentMap = useMemo(() => new Map(shipments.map(s => [s.id, s])), [shipments]);
  function itemFilter(item: BoxItem): Filter {
    const status = item.shipmentId ? shipmentMap.get(item.shipmentId)?.status : null;
    if (status === "delivered") return "entregues";
    if (status === "posted") return "transporte";
    return "receber";
  }
  const counts = Object.fromEntries(filters.map(f => [f.key,
    items.filter(item => itemFilter(item) === f.key).reduce((sum, item) => sum + item.quantity, 0),
  ]));
  const groups = new Map<string, BoxItem[]>();
  const needle = search.trim().toLocaleLowerCase("pt-BR");
  for (const item of items) {
    const shipment = item.shipmentId ? shipmentMap.get(item.shipmentId) : undefined;
    if (itemFilter(item) !== filter) continue;
    if (needle && !`${item.title} ${item.code} ${item.kind} ${shipment?.code ?? ""} ${shipment?.tracking_code ?? ""}`.toLocaleLowerCase("pt-BR").includes(needle)) continue;
    const key = item.shipmentId ?? `planned:${item.date ?? "unknown"}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const sortedGroups = [...groups.entries()].sort(([a, rowsA], [b, rowsB]) => {
    const dateA = shipmentMap.get(a)?.batch_date ?? rowsA[0].date ?? "9999";
    const dateB = shipmentMap.get(b)?.batch_date ?? rowsB[0].date ?? "9999";
    return filter === "receber" ? dateA.localeCompare(dateB) : dateB.localeCompare(dateA);
  });

  return <div className="flex min-w-0 flex-col gap-4">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold"><Package className="size-5 text-ouro-ink" />Minha caixa</h1>
        <p className="mt-1 text-sm text-muted-foreground">Seus lotes pagos, compras da loja, prêmios e reposições.</p>
      </div>
      <Button size="sm" variant="outline" disabled={refreshing} onClick={() => startRefresh(() => router.refresh())} aria-label="Atualizar minha caixa"><RefreshCw className={refreshing ? "size-4 animate-spin" : "size-4"} /></Button>
    </div>
    <div className="grid grid-cols-3 gap-2" aria-label="Situação dos itens">
      {filters.map(f => <button key={f.key} onClick={() => setFilter(f.key)} aria-pressed={filter === f.key} className={`rounded-xl border p-3 text-center text-xs ${filter === f.key ? "border-ouro bg-amarelo/10" : "bg-card"}`}>
        <strong className="block text-xl">{counts[f.key]}</strong>{f.label}
      </button>)}
    </div>
    <label className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2">
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <span className="sr-only">Buscar item ou rastreio</span>
      <input className="min-w-0 flex-1 bg-transparent text-sm outline-none" value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar item, código ou rastreio" />
    </label>
    {sortedGroups.length === 0 && <p className="rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground">{needle ? "Nenhum item encontrado nessa situação." : "Nenhum item nessa situação."}</p>}
    {sortedGroups.map(([key, rows]) => {
      const shipment = shipmentMap.get(key);
      const date = shipment?.batch_date ?? rows[0].date;
      const quantity = rows.reduce((sum, item) => sum + item.quantity, 0);
      const separated = rows.every(item => item.separated);
      return <section key={key} className="min-w-0 overflow-hidden rounded-xl border bg-card">
        <header className="border-b bg-muted/30 p-4">
          <h2 className="flex items-center gap-2 font-semibold"><Truck className="size-4 shrink-0" />{shipment ? `Pacote ${shipment.code}` : date ? `Envio programado · ${formatDateBR(date)}` : "Data de envio a confirmar"}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{quantity} {quantity === 1 ? "item" : "itens"}{shipment && date ? ` · Envio de ${formatDateBR(date)}` : ""}</p>
          <p className="mt-2 text-sm font-medium">{shipment ? statusLabels[shipment.status] ?? "Aguardando atualização" : separated ? "Separado pela equipe · aguardando etiqueta" : "Aguardando separação"}</p>
          {shipment?.tracking_code && <p className="mt-2 break-all font-mono text-xs">{shipment.tracking_code}</p>}
          {shipment?.tracking_url && <a className="mt-2 inline-block text-sm font-semibold underline" href={shipment.tracking_url} target="_blank" rel="noopener noreferrer">Acompanhar entrega</a>}
        </header>
        <ul className="divide-y">
          {rows.map(item => <li key={`${item.kind}:${item.id}`} className="p-4">
            <p className="text-[11px] text-muted-foreground">{item.kind} · {item.code}</p>
            <p className="mt-1 break-words text-sm font-semibold">{item.quantity > 1 ? `${item.quantity} × ` : ""}{item.href ? <Link href={item.href} className="underline decoration-muted-foreground/40 underline-offset-4">{item.title}</Link> : item.title}</p>
            {filter === "receber" && <p className="mt-1 text-xs text-muted-foreground">{item.separated ? "Separação registrada pela equipe" : "Aguardando registro de separação"}</p>}
          </li>)}
        </ul>
      </section>;
    })}
    <div className="flex justify-center gap-5 text-sm"><Link href="/painel/lotes" className="underline">Ver meus lotes</Link><Link href="/painel/historico" className="underline">Histórico completo</Link></div>
  </div>;
}
