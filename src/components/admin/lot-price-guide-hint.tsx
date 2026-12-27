"use client";
import { Info, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBRL } from "@/lib/lots";
import { assessLotPrice, lotPriceGuide } from "@/lib/lot-price-guide";

/**
 * Guia de preço inicial sob os campos do lote: mostra o padrão histórico do
 * formato/tipo detectado e avisa quando o inicial foge dele. Não bloqueia
 * salvar nem agendar — preço alterado de propósito continua valendo.
 */
export function LotPriceGuideHint({ title, description, startCents, catalogoIds, referenceCents, onApply }: {
  title: string;
  description?: string;
  startCents: number;
  catalogoIds?: string[];
  referenceCents?: number | null;
  onApply?: (startCents: number) => void;
}) {
  const guide = lotPriceGuide({ title, description, catalogoIds, referenceCents });
  if (!guide) return null;
  const assessment = assessLotPrice(guide, startCents);
  const foraDoPadrao = assessment.status === "acima" || assessment.status === "abaixo";
  const padrao = guide.rangeCents
    ? `${formatBRL(guide.rangeCents[0] / 100)} a ${formatBRL(guide.rangeCents[1] / 100)}`
    : guide.suggestedCents !== null
      ? formatBRL(guide.suggestedCents / 100)
      : null;
  return (
    <div
      role={foraDoPadrao ? "alert" : "status"}
      className={`grid gap-1 rounded-lg border p-3 text-xs ${foraDoPadrao
        ? "border-amber-500/50 bg-amber-50/70 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100"
        : "border-border bg-muted/30 text-muted-foreground"}`}
    >
      <p className="flex flex-wrap items-center gap-1.5 font-medium">
        {foraDoPadrao ? <TriangleAlert className="size-3.5 shrink-0" /> : <Info className="size-3.5 shrink-0" />}
        <span>Guia de preço: {guide.label}{padrao ? <> — padrão histórico <strong>{padrao}</strong></> : ""}</span>
        {onApply && guide.suggestedCents !== null && startCents !== guide.suggestedCents && (
          <Button type="button" size="sm" variant="outline" className="ml-auto h-7 px-2 text-xs"
            onClick={() => onApply(guide.suggestedCents!)}>
            Usar {formatBRL(guide.suggestedCents / 100)}
          </Button>
        )}
      </p>
      <p>{assessment.message}</p>
    </div>
  );
}
