"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, Truck } from "lucide-react";

import { ShipmentStatusBadge } from "@/components/admin/shipments/shipment-status-badge";
import { EmptyState } from "@/components/empty-state";
import { cn } from "@/lib/utils";
import type { Shipment, ShipmentStatus } from "@/lib/shipments";
import { formatDateBR } from "@/lib/lots";

const STEPS = ["Separação", "Etiqueta", "Postagem", "Entregue"] as const;

/** Quantas etapas do stepper já estão concluídas para cada status. */
function stepsDone(status: ShipmentStatus): number | null {
  switch (status) {
    // "Etiqueta pendente": separação concluída, etiqueta em aberto.
    case "pending":
      return 1;
    case "released":
      return 2;
    case "posted":
      return 3;
    case "delivered":
      return 4;
    case "cancelled":
      return null;
  }
}

function Stepper({ status, local }: { status: ShipmentStatus; local?: boolean }) {
  const steps = local ? ["Preparação", "Saída", "Em entrega", "Entregue"] : STEPS;
  const done = stepsDone(status);
  if (done == null) return null;
  const allDone = done === steps.length;

  return (
    <div className="mt-3 flex min-w-0 flex-col gap-2 border-t pt-3">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-[10px] font-bold uppercase min-[400px]:grid-cols-4">
        {steps.map((step, index) => {
          const isDone = index < done;
          const isCurrent = !allDone && index === done;

          return (
            <span
              key={step}
              className={cn(
                "flex min-w-0 items-center gap-1",
                isDone
                  ? "text-ouro-ink"
                  : isCurrent
                    ? "text-foreground"
                    : "text-muted-foreground",
              )}
            >
              {isDone ? (
                <Check className="size-3 shrink-0" />
              ) : isCurrent ? (
                <span className="relative flex size-1.5 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amarelo opacity-75" />
                  <span className="relative inline-flex size-1.5 rounded-full bg-amarelo" />
                </span>
              ) : null}
              {step}
            </span>
          );
        })}
      </div>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
        {steps.map((step, index) => (
          <span
            key={step}
            className={cn(
              "h-full flex-1",
              index < done
                ? "bg-ouro"
                : index === done
                  ? "bg-amarelo"
                  : "bg-transparent",
            )}
          />
        ))}
      </div>
    </div>
  );
}

export function ClientShipmentsCard({
  shipments,
  total,
}: {
  shipments: Shipment[];
  /** Total real (head-count); a lista pode vir capada em 20. */
  total?: number;
}) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const count = total ?? shipments.length;

  async function copyTracking(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
      window.setTimeout(() => setCopied((current) => current === code ? null : current), 1600);
    } catch {
      setCopied(null);
    }
  }

  function toggleLots(id: string) {
    setExpanded((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id]);
  }

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-end justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <h2 className="text-base font-bold tracking-tight">Seus Envios</h2>
          <span className="text-xs leading-relaxed text-muted-foreground">
            {count === 0
              ? "Quando seus lotes pagos forem postados (às terças), o código de rastreio aparece aqui."
              : `${count} ${count === 1 ? "envio" : "envios"} em andamento ou entregues.`}
          </span>
        </div>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Truck className="size-5" />
        </span>
      </div>

      {count === 0 && (
        <EmptyState
          image="/brand/empty-shipments.png"
          title="Nenhum envio ainda"
          description="Assim que seus lotes pagos forem postados (às terças), o rastreio aparece aqui."
        />
      )}

      <div className="flex min-w-0 flex-col gap-3">
        {shipments.map((shipment) => (
          <div
            key={shipment.id}
            className="flex min-w-0 max-w-full flex-col rounded-xl bg-card p-3 shadow-sm ring-1 ring-foreground/10 sm:p-4"
          >
            <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amarelo/15 text-ouro-ink">
                  <Truck className="size-[18px]" />
                </span>
                <div className="min-w-0">
                  <span className="block text-sm font-bold [overflow-wrap:anywhere]">
                    {shipment.carrier ?? shipment.service_name ?? "Envio"}
                  </span>
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    {(shipment.lots?.length ?? 0)>0 ? `Pacote com ${shipment.lots!.length} ${shipment.lots!.length===1?'lote':'lotes'}` : shipment.freight_payer==='company' ? 'Envio do seu prêmio' : 'Seu pacote'}
                    {` · Previsto ${formatDateBR(shipment.batch_date)}`}
                  </span>
                </div>
              </div>
              <ShipmentStatusBadge status={shipment.status} deliveryMethod={shipment.delivery_method} />
            </div>
            {shipment.freight_payer==='company' && <p className="mt-2 text-xs font-medium text-ouro-ink">Frete do prêmio por nossa conta.</p>}
            {!!shipment.logisticsPending?.length && <div className="mt-3 grid min-w-0 gap-1 rounded-lg border p-3 text-xs [overflow-wrap:anywhere]"><p className="font-semibold">Itens adicionais neste pacote</p>{shipment.logisticsPending.map(item=><p key={item.id}>{item.quantity} × {item.title}</p>)}</div>}
            {shipment.tracking_code && <p className="mt-3 min-w-0 rounded-lg bg-muted/50 p-2.5 text-xs text-muted-foreground">Código de rastreio<span className="mt-1 block break-all font-mono font-semibold text-foreground">{shipment.tracking_code}</span></p>}

            {(shipment.storeOrders?.length ?? 0)>0 && <div className="mt-3 grid min-w-0 gap-2 rounded-lg border p-3 text-xs [overflow-wrap:anywhere]"><p className="font-semibold">Produtos da loja neste pacote</p>{shipment.storeOrders?.map(order=><div key={order.id} className="min-w-0"><p className="font-medium">{order.code}</p>{order.items.filter(item=>item.delivery_kind==='physical').map((item,index)=><p key={index}>{item.quantity}× {item.name}</p>)}</div>)}</div>}
            {(shipment.lots?.length ?? 0) > 0 && (
              <div className="mt-2 grid min-w-0 gap-1.5 sm:flex sm:flex-wrap">
                {(expanded.includes(shipment.id) ? shipment.lots : shipment.lots?.slice(0, 3))?.map((lot) => (
                  <Link
                    key={lot.id}
                    href={`/painel/lotes/${lot.code}`}
                    title={`${lot.code} · ${lot.title}`}
                    className="min-w-0 max-w-full rounded bg-muted px-2 py-2 font-mono text-[10px] leading-relaxed tracking-wide text-muted-foreground transition [overflow-wrap:anywhere] hover:text-foreground"
                  >
                    {lot.code} • {lot.title}
                  </Link>
                ))}
                {(shipment.lots?.length ?? 0) > 3 && (
                  <button type="button" onClick={() => toggleLots(shipment.id)} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-[10px] font-semibold text-ouro-ink hover:text-foreground" aria-expanded={expanded.includes(shipment.id)}>
                    {expanded.includes(shipment.id) ? <><ChevronUp className="size-3" /> Mostrar menos</> : <><ChevronDown className="size-3" /> +{shipment.lots!.length - 3} lotes</>}
                  </button>
                )}
              </div>
            )}

            {!!shipment.boxPhotos?.length && (
              <div className="mt-3 grid min-w-0 gap-2 rounded-lg border p-3">
                <p className="text-xs font-semibold">Foto da sua caixa</p>
                <p className="text-xs text-muted-foreground">Conteúdo fotografado na separação, antes de fechar o pacote.</p>
                <div className="grid grid-cols-2 gap-2">
                  {shipment.boxPhotos.map((photo, index) => (
                    <a key={photo.id} href={photo.url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir foto ${index + 1} da sua caixa`}>
                      {/* URL assinada temporária do bucket privado: sem otimizador. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo.url} alt={`Conteúdo da sua caixa, foto ${index + 1}`} className="aspect-[4/3] w-full rounded-md border object-cover" loading="lazy" />
                    </a>
                  ))}
                </div>
              </div>
            )}
            <Stepper status={shipment.status} local={shipment.delivery_method === "motoboy"} />
            {shipment.delivery_note && <p className="mt-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">{shipment.delivery_note}</p>}

            {(
              <div className="mt-3 flex min-w-0 flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                  Referência OCDL <span className="font-mono font-semibold">{shipment.code}</span>
                </span>
                <div className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                {shipment.tracking_code && (
                  <button type="button" onClick={() => void copyTracking(shipment.tracking_code!)} className="inline-flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-semibold text-muted-foreground hover:text-foreground" aria-label={`Copiar rastreio ${shipment.tracking_code}`}>
                    <Copy className="size-3.5" /> {copied === shipment.tracking_code ? "Copiado" : "Copiar código"}
                  </button>
                )}
                {(shipment.tracking_url || shipment.tracking_code) && (
                  <a
                    href={shipment.tracking_url || `https://rastreamento.superfrete.com/#${encodeURIComponent(shipment.tracking_code!)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Rastrear o envio ${shipment.code}`}
                    className="flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-bold uppercase tracking-wider text-ouro-ink transition hover:text-foreground"
                  >
                    Rastrear
                    <ExternalLink className="size-3.5" />
                  </a>
                )}
                {shipment.delivery_method !== "motoboy" && !shipment.tracking_url && !shipment.tracking_code && (
                  <button type="button" disabled className="col-span-2 min-h-11 cursor-not-allowed rounded-lg border px-2 text-[11px] text-muted-foreground" title="O código de rastreio ainda não está disponível.">
                    Rastrear · indisponível
                  </button>
                )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
