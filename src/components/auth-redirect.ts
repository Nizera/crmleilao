"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import type { AuthFormState } from "@/app/actions/auth";

/**
 * Navega após o login sem prender o botão na renderização do destino.
 *
 * A server action só autentica e devolve o caminho; quem navega é o cliente,
 * então o dashboard/painel carrega com o skeleton da própria rota em vez de
 * segurar o "Entrando…" até o servidor terminar de renderizar tudo.
 */
export function useAuthRedirect(state: AuthFormState) {
  const router = useRouter();
  const redirectTo = state?.redirectTo;

  useEffect(() => {
    if (!redirectTo) return;
    router.replace(redirectTo);
    router.refresh();
  }, [redirectTo, router]);
}
