"use client";
import Image from "next/image";
import { ArrowRight, Check, Copy, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePaymentExpired } from "./use-payment-expired";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import { envelopeMoney as money, envelopePaymentLabels, type EnvelopeOrder } from "@/lib/envelopes";

export function EnvelopePaymentView({order,checking,paused,error,available,verify,open,continueShopping}: {
  order: EnvelopeOrder; checking: boolean; paused: boolean; error: string; available: number;
  verify: () => void; open: () => void; continueShopping: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const confirmation = useRef<HTMLHeadingElement>(null);
  const paid = order.status === "paid";
  useEffect(() => {if (paid) confirmation.current?.focus();}, [paid]);
  const pending = ["creating","pending"].includes(order.status);
  const expired = usePaymentExpired(order.expires_at);
  return <div className="envelope-payment-flow">
    {paid ? <>
      <div className="envelope-payment-check"><Check aria-hidden="true" size={28} /></div>
      <h2 ref={confirmation} tabIndex={-1} id="envelope-checkout-title">Pagamento confirmado!</h2>
      <p>{order.kind === "freight" ? "O frete das suas figurinhas está pago." : available ? available === 1 ? "Seu pacotinho está pronto para abrir." : "Seus pacotinhos estão prontos para abrir." : checking ? "Carregando seus pacotinhos…" : "Seu pagamento está salvo na sua conta."}</p>
      {order.kind === "pack" && <Image className="envelope-payment-pack" unoptimized src={envelopePackImage(order.snapshot.image)} width={160} height={230} alt={`Pacotinho ${order.snapshot.name}`} />}
      <strong>{order.kind === "freight" ? "Frete dos pacotinhos" : `${order.snapshot.name} · ${order.quantity} ${order.quantity === 1 ? "pacotinho" : "pacotinhos"}`}</strong>
      <p>{money(order.amount_cents)} · Pago</p>
      {order.catalog_id==="ano-novo" && order.paid_at && !order.refunded_cents && order.amount_cents>0 && !order.admin_grant_batch &&
        <a href="/painel/perfil?aba=medalhas" className="flex items-center justify-center gap-2 text-sm font-bold underline">
          <Image src="/envelopes/medals/ano-novo.png" width={40} height={40} alt="" unoptimized />
          Ver medalha de participante · Virada 2027
        </a>}
      {available > 0 && <button disabled={checking} className="client-envelope-add" onClick={open}>{available === 1 ? "Abrir pacotinho" : "Abrir pacotinhos"}<ArrowRight aria-hidden="true" size={18}/></button>}
      {checking && <p role="status"><Loader2 aria-hidden="true" className="inline size-4 animate-spin"/> Atualizando sua compra…</p>}
      <button className="client-envelope-textButton" onClick={continueShopping}>{order.kind === "freight" ? "Voltar aos pacotinhos" : "Continuar comprando"}</button>
    </> : <>
      <div className="envelope-payment-product">
        {order.kind === "pack" && <Image unoptimized src={envelopePackImage(order.snapshot.image)} width={66} height={88} alt={order.snapshot.name}/>}
        <div><strong>{order.kind === "freight" ? "Frete dos pacotinhos" : order.snapshot.name}</strong><p>{order.kind === "pack" ? `${order.quantity} ${order.quantity === 1 ? "pacotinho" : "pacotinhos"}` : "Envio das suas figurinhas"}</p>{order.kind === "pack" && (order.freight_cents ?? 0) > 0 && <p>Pacotes {money(order.amount_cents - (order.freight_cents ?? 0))} + frete do envio {money(order.freight_cents ?? 0)}</p>}<strong>{money(order.amount_cents)}</strong></div>
      </div>
      <h2 id="envelope-checkout-title">{checking ? "Conferindo seu pagamento…" : pending ? "Aguardando pagamento" : envelopePaymentLabels[order.status]}</h2>
      {checking ? <div className="envelope-payment-checking" role="status"><Loader2 aria-hidden="true" size={36} className="animate-spin"/><p>Estamos consultando a confirmação do seu Pix.</p></div> : <>
        {!expired && pending && order.qr_code_base64 && <Image className="envelope-payment-qr" unoptimized src={order.qr_code_base64.startsWith("data:") ? order.qr_code_base64 : `data:image/png;base64,${order.qr_code_base64}`} width={180} height={180} alt="QR Code do Pix"/>}
        {!expired && pending && order.qr_code && <>
          <button className="client-envelope-add" onClick={async () => {try {await navigator.clipboard.writeText(order.qr_code!);setCopyStatus("Código Pix copiado.");} catch {setCopyStatus("Abra o código Pix abaixo para selecionar e copiar.");}}}><Copy aria-hidden="true" size={16}/> Copiar código Pix</button>
          <p role="status">{copyStatus}</p>
          <details className="envelope-payment-code"><summary>Ver código Pix</summary><textarea readOnly spellCheck={false} aria-label="Pix copia e cola" value={order.qr_code}/></details>
        </>}
        {pending && !expired && <p>{order.qr_code ? "Pague no seu banco e volte para cá." : "Preparando seu Pix. Aguarde a atualização automática."}</p>}
      </>}
      {expired && pending && <p>A validade deste Pix terminou. Verifique se o pagamento foi confirmado.</p>}
      {pending && <p className="envelope-payment-note">{paused ? "A consulta automática foi pausada. Toque em verificar para continuar." : "Verificamos a confirmação automaticamente."}</p>}
      {pending && order.expires_at && <small>Válido até {new Date(order.expires_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})} · São Paulo</small>}
      <p className="envelope-payment-note">Você não precisa gerar outro Pix para esta compra.</p>
    </>}
    {error && <p role="status">{error}</p>}
    {(!paid || !!error) && <button disabled={checking} className="client-envelope-textButton envelope-payment-verify" onClick={verify}>{checking ? "Conferindo…" : "Já paguei · verificar"}</button>}
    <small className="envelope-payment-reference">{order.code}</small>
  </div>;
}
