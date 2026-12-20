"use client";

import type { ComponentProps, ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

/**
 * Botão que vira progresso durante a ação (microinteração da etapa 1).
 *
 * - Largura e altura estáveis: o rótulo normal e o de progresso ocupam a
 *   mesma célula de grid, então o botão já nasce com a largura do maior
 *   dos dois e nada ao redor se desloca quando a ação começa.
 * - Transições de 200–300ms, desligadas com `prefers-reduced-motion`
 *   (`motion-reduce:`), incluindo o giro do spinner.
 * - `aria-busy` + `disabled` enquanto pendente; a lógica da ação não muda,
 *   quem chama continua dono do estado (`pending`).
 * - `progress` opcional desenha a barra determinada (ex.: 3/12); sem ele,
 *   a barra fica indeterminada (pulso) e o `pendingLabel` carrega o total.
 */
export function ProgressButton({
  pending = false,
  pendingLabel,
  progress,
  disabled,
  className,
  children,
  ...props
}: ComponentProps<typeof Button> & {
  pending?: boolean;
  pendingLabel?: ReactNode;
  progress?: { current: number; total: number } | null;
}) {
  const determinate =
    progress && progress.total > 0
      ? Math.min(1, Math.max(0, progress.current / progress.total))
      : null;
  return (
    <Button
      {...props}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-pending={pending || undefined}
      className={cn(
        "relative overflow-hidden transition-[background-color,opacity] duration-200 motion-reduce:transition-none",
        className,
      )}
    >
      <span className="grid items-center justify-items-center">
        <span
          aria-hidden={pending || undefined}
          className={cn(
            "col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-[opacity,transform] duration-200 motion-reduce:transition-none",
            pending && "pointer-events-none -translate-y-1 opacity-0 motion-reduce:translate-y-0",
          )}
        >
          {children}
        </span>
        <span
          aria-hidden={!pending || undefined}
          className={cn(
            "col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-[opacity,transform] duration-200 motion-reduce:transition-none",
            !pending && "pointer-events-none translate-y-1 opacity-0 motion-reduce:translate-y-0",
          )}
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          {pendingLabel ?? children}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-x-0 bottom-0 h-0.5 origin-left bg-current transition-[transform,opacity] duration-300 motion-reduce:transition-none",
          pending ? "opacity-60" : "opacity-0",
          pending && determinate === null && "animate-pulse motion-reduce:animate-none",
        )}
        style={{
          transform: `scaleX(${pending ? (determinate ?? 1) : 0})`,
        }}
      />
    </Button>
  );
}
