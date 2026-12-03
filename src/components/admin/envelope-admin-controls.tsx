"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { configureEnvelopesAction, handleEnvelopeLogisticsAction, reconcileEnvelopesAction } from "@/app/actions/envelopes";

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
