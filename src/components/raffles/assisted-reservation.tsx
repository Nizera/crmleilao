"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Copy, Search, Ticket, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { reserveAssisted, searchRaffleCustomers } from "@/app/actions/raffle-express";
import { raffleMoney, type Raffle } from "@/lib/raffles";
import { rafflePriceQuote } from "@/lib/raffle-pricing";

type Customer={id:string;name:string|null;phone_e164:string;email:string|null};
type Props={campaign:Raffle;available:number[]|null;whatsapp:boolean};

export function AssistedReservation(props:Props){
  const ref=useRef<HTMLDialogElement>(null);
  const [version,setVersion]=useState(0);
  const router=useRouter();
  return <>
    <Button onClick={()=>ref.current?.showModal()}><Ticket/>Reservar para cliente</Button>
    <dialog ref={ref} aria-labelledby="assisted-title" onClose={()=>{setVersion(v=>v+1);router.refresh();}}
      className="m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border bg-background p-5 text-left text-foreground shadow-xl backdrop:bg-black/60">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 id="assisted-title" className="text-lg font-bold">Reservar para cliente</h2>
        <Button aria-label="Fechar" variant="ghost" size="icon" onClick={()=>ref.current?.close()}><X/></Button>
      </div>
      <AssistedForm {...props} key={version}/>
    </dialog>
  </>;
}

function AssistedForm({campaign:c,available,whatsapp}:Props){
  const [query,setQuery]=useState(""), [rows,setRows]=useState<Customer[]|null>(null);
  const [customer,setCustomer]=useState<Customer|null>(null), [newBuyer,setNewBuyer]=useState(false);
  const [name,setName]=useState(""), [phone,setPhone]=useState(""), [email,setEmail]=useState("");
  const [auto,setAuto]=useState(c.selection_mode==="automatic"), [qty,setQty]=useState(c.min_quantity);
  const [manual,setManual]=useState(""), [notify,setNotify]=useState(false);
  const [result,setResult]=useState<{path:string;message:string}|null>(null);
  const [error,setError]=useState(""), [busy,start]=useTransition();
  const key=useRef("");
  const numbers=manual.trim()?manual.trim().split(/[\s,;]+/).map(x=>/^\d+$/.test(x)?Number(x):-1):[];
  const count=auto?qty:numbers.length;
  const price=rafflePriceQuote(c.unit_price,c.price_tiers??[],count);
  const valid=Number.isInteger(count) && count>=c.min_quantity && count<=c.max_quantity &&
    (auto || (new Set(numbers).size===count && numbers.every(n=>n>=0 && n<c.total_numbers)));
  function choose(row:Customer|null){
    setCustomer(row);setNewBuyer(!row);setName(row?.name??"");setPhone(row?.phone_e164??"");setEmail(row?.email??"");
    setError("");key.current="";
  }
  if(result) return <div className="grid gap-3 text-sm">
    <strong role="status">Reserva criada para {name||phone}</strong>
    <textarea aria-label="Mensagem com o link do Pix" readOnly rows={7} className="rounded-lg border p-3" value={result.message} onFocus={e=>e.target.select()}/>
    <Button onClick={async()=>{
      try{await navigator.clipboard.writeText(result.message);setError("Mensagem copiada.");}
      catch{setError("Selecione e copie o texto acima.");}
    }}><Copy/>Copiar mensagem</Button>
    <a href={result.path} target="_blank" rel="noreferrer" className="underline">Abrir página do Pix</a>
    {notify && <p>Envio solicitado ao WhatsApp. Confira a entrega antes de reenviar.</p>}
    <p role="status">{error}</p>
  </div>;
  return <div className="grid gap-4 text-sm">
    {!customer && !newBuyer ? <>
      <form className="flex items-end gap-2" onSubmit={e=>{e.preventDefault();start(async()=>{
        setError("");setRows(null);
        try{const r=await searchRaffleCustomers(query);if(r.ok)setRows(r.data);else setError(r.error);}
        catch{setError("Não foi possível buscar. Tente novamente.");}
      });}}>
        <label className="grid min-w-0 flex-1 gap-1">Nome, telefone ou final
          <Input required maxLength={64} value={query} placeholder="Ex. 1227" onChange={e=>{setQuery(e.target.value);setRows(null);}}/>
        </label>
        <Button disabled={busy} type="submit"><Search/>{busy?"Buscando…":"Buscar"}</Button>
      </form>
      {rows && !rows.length && <p role="status">Nenhum cliente encontrado.</p>}
      {rows?.map(row=><button key={row.id} className="rounded-lg border p-3 text-left hover:bg-muted" onClick={()=>choose(row)}>
        <strong className="block">{row.name||"Sem nome"}</strong>{row.phone_e164} · {row.email||"Sem e-mail no perfil"}
      </button>)}
      <Button variant="outline" onClick={()=>choose(null)}>Cadastrar novo cliente</Button>
    </> : <form onSubmit={e=>{
      e.preventDefault();
      if(!valid || busy) return;
      start(async()=>{
        setError("");key.current ||= crypto.randomUUID();
        try{
          const r=await reserveAssisted({campaign:c.id,key:key.current,unit:price.unit_price,total:price.total,
            notify,...(auto?{quantity:qty}:{numbers})},{selected:customer?.id??null,name,phone,email});
          if(r.ok)setResult(r.data);else setError(r.error);
        }catch{setError("Confira as reservas antes de repetir. A conexão falhou.");}
      });
    }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3">
        <div className="flex justify-between gap-2 rounded-xl bg-muted p-3">
          <div className="min-w-0 break-words"><strong>{customer?name||"Sem nome":"Novo cliente"}</strong><p>{customer && phone}</p></div>
          <button type="button" className="underline" onClick={()=>{setNewBuyer(false);setCustomer(null);setError("");}}>Trocar</button>
        </div>
        {newBuyer && <>
          <label>Nome<Input required minLength={2} maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label>
          <label>WhatsApp com DDD<Input type="tel" required value={phone} onChange={e=>setPhone(e.target.value)}/></label>
        </>}
        <label>E-mail para o Pix<Input type="email" disabled={!!customer?.email} required={newBuyer} value={email} onChange={e=>setEmail(e.target.value)}/></label>
        {!customer?.email && !newBuyer && <p className="text-xs">Deixe em branco se já usou um e-mail nesta modalidade.</p>}
        <strong>{c.title} · {c.min_quantity} a {c.max_quantity} cotas</strong>
        {c.selection_mode==="both" && <label>Seleção
          <select value={auto?"auto":"manual"} onChange={e=>setAuto(e.target.value==="auto")} className="block w-full rounded-lg border bg-background p-2">
            <option value="manual">Escolher números</option><option value="auto">Aleatória</option>
          </select>
        </label>}
        {auto?<label>Quantidade<Input type="number" required min={c.min_quantity} max={c.max_quantity} value={qty} onChange={e=>setQty(Number(e.target.value))}/></label>:
          <label>Números separados por vírgula<textarea required rows={3} className="w-full rounded-lg border p-2" value={manual} onChange={e=>setManual(e.target.value)}/></label>}
        {available?.length===0 && <p role="status">Nenhuma cota disponível. Atualize a campanha para conferir.</p>}
        {available && available.length>0 && available.length<=c.max_quantity &&
          <Button variant="outline" type="button" onClick={()=>{setQty(available.length);setManual(available.join(", "));}}>
            Selecionar todas as {available.length} disponíveis
          </Button>}
        {available && available.length>c.max_quantity && <p>{available.length} livres. O limite por reserva é {c.max_quantity}.</p>}
        <div className="rounded-xl bg-muted p-3" aria-live="polite">
          {valid?<><strong>{count} × {raffleMoney(price.unit_price)} = {raffleMoney(price.total)}</strong>
            {price.discount>0 && <p>Desconto de {raffleMoney(price.discount)}</p>}</>:<p>Confira os limites e evite números repetidos.</p>}
        </div>
        {whatsapp && <label className="flex gap-2"><input type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/>Cliente autorizou o envio da reserva, lembrete, confirmação e prêmio pelo WhatsApp.</label>}
        <label className="flex gap-2"><input type="checkbox" required/>Conferi o cliente, o telefone e o total.</label>
        <Button type="submit" className="h-11" disabled={!valid||busy||available?.length===0}>{busy?"Reservando…":"Confirmar e gerar Pix"}</Button>
      </fieldset>
    </form>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;
}
