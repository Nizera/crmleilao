"use client";

import { useEffect } from "react";
import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Abre a caixa de impressão ao chegar na página de impressão dos lotes
 * (botão "Imprimir tudo") e deixa o botão para reimprimir sem recarregar.
 */
export function AutoPrint() {
  useEffect(() => {
    const timer = window.setTimeout(() => window.print(), 400);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <Button type="button" onClick={() => window.print()}>
      <Printer />
      Imprimir
    </Button>
  );
}
