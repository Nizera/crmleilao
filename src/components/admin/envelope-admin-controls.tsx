"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setEnvelopePublicAccessAction, configureEnvelopesAction, handleEnvelopeLogisticsAction, reconcileEnvelopesAction } from "@/app/actions/envelopes";

export function EnvelopeConfigForm({ children }: { children: React.ReactNode }) {
  const [pending, start] = useTransition(); const router = useRouter();
  return <form action={form => start(async () => { const r = await configureEnvelopesAction(form); if (!r.ok) toast.error(r.error); else { toast.success("Configuração salva. Compras anteriores mantêm as regras originais."); router.refresh(); } })} className="space-y-4 rounded-xl border p-5"><fieldset disabled={pending} className="space-y-4">{children}<button className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground" type="submit">{pending ? "Salvando…" : "Salvar configuração"}</button></fieldset></form>;
}
export function EnvelopeReconcileButton({ disabled }: { disabled: boolean }) {
  const [pending, start] = useTransition(); const router = useRouter();
  return <button disabled={pending || disabled} className="rounded-lg border px-4 py-2 text-sm" onClick={() => start(async () => { const r = await reconcileEnvelopesAction(); if (!r.ok) toast.error(r.error); else { toast.success(`${r.data.checked} pagamentos conferidos; ${r.data.failed} precisam de nova consulta.`); router.refresh(); } })}>{pending ? "Conferindo…" : "Conferir pagamentos"}</button>;
}
export function EnvelopeBoxButtons({ id, boxed, linked, disabled }: { id: string; boxed: boolean; linked: boolean; disabled: boolean }) {
  const [pending, start] = useTransition(); const router = useRouter();
  return <button disabled={disabled || pending || (linked && boxed)} className="rounded-md border px-3 py-2 text-xs" onClick={() => start(async () => { const r = await handleEnvelopeLogisticsAction(id, boxed ? "reopen" : "box"); if (!r.ok) toast.error(r.error); else { router.refresh(); toast.success(boxed ? "Separação reaberta." : "Figurinha na caixa do cliente."); } })}>{boxed ? "Reabrir separação" : "Colocar na caixa"}</button>;
}

export function EnvelopeAccessToggle({ isPublic }: {isPublic: boolean}) {
  const [pending,start] = useTransition();
  const router = useRouter();
  return <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5">
    <div className="grid gap-1"><h2 className="font-semibold">Acesso de todos os clientes</h2>
      <p className="text-sm text-muted-foreground">{isPublic
        ? "O pacote aparece no painel de todos os clientes."
        : "O pacote aparece apenas para as contas autorizadas."}</p></div>
    <button type="button" role="switch" aria-checked={isPublic} aria-label="Acesso de todos os clientes"
      disabled={pending} className={`min-h-10 rounded-lg px-4 py-2 text-sm font-medium ${isPublic ? "bg-primary text-primary-foreground" : "border"}`}
      onClick={() => start(async () => {
        try {
          const result = await setEnvelopePublicAccessAction(!isPublic);
          if (!result.ok) {toast.error(result.error);return;}
          toast.success(isPublic ? "Acesso restrito às contas autorizadas." : "Acesso liberado para todos os clientes.");
          router.refresh();
        } catch {toast.error("Não foi possível alterar o acesso. Tente novamente.");}
      })}>{pending ? "Salvando…" : isPublic ? "Ativado · Desativar" : "Desativado · Ativar"}</button>
  </section>;
}
