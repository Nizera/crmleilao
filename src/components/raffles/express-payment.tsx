"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Copy, Ticket } from "lucide-react";
import { readRafflePayment, type PublicPayment } from "@/app/actions/raffle-express";
import { raffleMoney, raffleStatus } from "@/lib/raffles";
import { Button } from "@/components/ui/button";
import { ReservationCountdown } from "./reservation-countdown";
import { usePaymentExpired } from "@/components/client/use-payment-expired";

export function ExpressPayment(){
  const [order,setOrder]=useState<PublicPayment|null>(null);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const expired=usePaymentExpired(order?.deadline??null);
  useEffect(()=>{
    let active=true, timer:ReturnType<typeof setTimeout>;
    async function update(){
      try{
        const r=await readRafflePayment(location.hash.slice(1));
        if(!active) return;
        if(!r.ok){setOrder(null);setError(r.error);return;}
        setOrder(r.data);setError("");
        if(!["creating","pending"].includes(r.data.status) || Date.parse(r.data.deadline)+120000<Date.now()) return;
      }catch{if(active)setError("Conexão interrompida. Tentando novamente…");}
      if(active) timer=setTimeout(update,8000);
    }
    function reload(){location.reload();}
    window.addEventListener("hashchange",reload);
    void update();
    return ()=>{active=false;clearTimeout(timer);window.removeEventListener("hashchange",reload);};
  },[]);
  const pending=order && ["creating","pending"].includes(order.status);
  return <section className="mx-auto grid max-w-md gap-4 rounded-2xl border bg-background p-5 text-sm shadow-sm">
    <div className="flex items-center gap-2 font-bold"><Ticket/>Sua reserva</div>
    {error && <p role="alert">{error}</p>}
    {!order && !error && <p role="status">Conferindo sua reserva…</p>}
    {order && <>
      <header className="rounded-xl bg-muted p-4">
        <h1 className="text-lg font-bold">{order.title}</h1>
        <p>{order.code} · {order.numbers.length} {order.numbers.length===1?"cota":"cotas"}</p>
        <p className="my-2 max-h-32 overflow-auto break-words">{order.numbers.join(", ")}</p>
        <strong className="text-2xl">{raffleMoney(order.amount)}</strong>
      </header>
      <p role="status" className="font-semibold">{order.status==="paid"?"Pagamento confirmado. Boa sorte!":
        pending && expired?"O prazo terminou. Aguarde a confirmação antes de fazer outra reserva.":
        order.status==="review"?"Em análise. Fale com a equipe antes de pagar novamente.":raffleStatus[order.status]}</p>
      {pending && !expired && <>
        <ReservationCountdown deadline={order.deadline}/>
        {order.qr ? <>
          <Button className="h-12" onClick={async()=>{
            try{await navigator.clipboard.writeText(order.qr!);setNotice("Pix copiado. Cole no aplicativo do seu banco.");}
            catch{setNotice("Selecione o código abaixo e copie manualmente.");}
          }}><Copy/>Copiar Pix</Button>
          <p role="status">{notice||"Após pagar, volte aqui para conferir a confirmação."}</p>
          {order.image && <Image src={"data:image/png;base64,"+order.image} alt="QR Code do Pix" unoptimized width={220} height={220} className="mx-auto bg-white p-2"/>}
          <label>Pix copia e cola<textarea readOnly rows={3} className="w-full rounded-lg border p-2 text-xs" value={order.qr} onFocus={e=>e.target.select()}/></label>
        </>:<p>Preparando o Pix. Esta tela atualiza automaticamente.</p>}
      </>}
    </>}
    <Link href="/rifas/minhas-cotas" className="text-center underline">Minhas cotas</Link>
  </section>;
}
