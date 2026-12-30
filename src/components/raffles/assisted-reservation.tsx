"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { RaffleNumberGrid } from "./raffle-number-grid";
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
  const link=props.campaign.payment_mode!=="pix"&&props.campaign.coin_price?<Button variant="outline" onClick={async e=>{
    const button=e.currentTarget;
    try{await navigator.clipboard.writeText(new URL("/painel/rifas/"+props.campaign.id,location.origin).href);button.textContent="Link copiado";}catch{button.textContent="Não foi possível copiar";}
  }}>Copiar link para o cliente escolher e pagar</Button>:null;
  if(props.campaign.payment_mode==="coins")return link;
  return <>{link}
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
  const [mode,setMode]=useState<"grid"|"manual"|"auto">(
    c.selection_mode==="automatic" ? "auto" : available?.length ? "grid" : "manual"
  );
  const [qty,setQty]=useState(c.min_quantity);
  const auto=mode==="auto";
  const grid=mode==="grid" && !!available?.length;
  const free=useMemo(()=>available && new Set(available),[available]);
  const rowsFree=useMemo(()=>available?.map(number=>({number,state:"available" as const}))??[],[available]);
  const [manual,setManual]=useState(""), [notify,setNotify]=useState(false);
  const [result,setResult]=useState<{path:string;message:string}|null>(null);
  const [error,setError]=useState(""), [busy,start]=useTransition();
  const key=useRef("");
  const numbers=manual.trim()?manual.trim().split(/[\s,;]+/).map(x=>/^\d+$/.test(x)?Number(x):-1):[];
  const count=auto?qty:numbers.length;
  const malformed=new Set(numbers).size!==numbers.length || numbers.some(n=>n<0 || n>=c.total_numbers);
  const unavailable=!malformed && numbers.some(n=>free && !free.has(n));
  const issue=malformed ? "Corrija números inválidos ou repetidos." : unavailable ? "Há cotas indisponíveis. Revise os números digitados." : "";
  const price=rafflePriceQuote(c.unit_price,c.price_tiers??[],count);
  const valid=Number.isInteger(count) && count>=c.min_quantity && count<=c.max_quantity &&
    (!free || count<=free.size) && (auto || !issue);
  function toggleNumber(n:number){
    if(numbers.includes(n)) setManual(numbers.filter(value=>value!==n).join(", "));
    else if(count<c.max_quantity) setManual([...numbers,n].join(", "));
  }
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
    </> : <form className="min-w-0" onSubmit={e=>{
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
        {c.selection_mode!=="automatic" && <div role="group" aria-label="Seleção de cotas" className="flex gap-1 rounded-xl bg-muted p-1">
          {(["grid","manual","auto"] as const).map(option=>{
            if(option==="auto" && c.selection_mode!=="both")return null;
            return <button type="button" key={option} aria-pressed={option==="grid"?grid:option==="manual"?!auto&&!grid:auto}
              disabled={option==="grid" && (!available?.length || !!issue)}
              onClick={()=>setMode(option)}
              className="min-h-9 flex-1 rounded-lg text-xs font-semibold aria-pressed:bg-background aria-pressed:shadow-sm disabled:opacity-50">
              {{grid:"Disponíveis",manual:"Digitar",auto:"Aleatória"}[option]}
            </button>;
          })}
        </div>}
        {auto?<label>Quantidade<Input type="number" required min={c.min_quantity} max={c.max_quantity} value={qty} onChange={e=>setQty(Number(e.target.value))}/></label>:
          grid && !issue ? <div className="rf-assisted-grid" role="group" aria-label="Cotas disponíveis">
            <RaffleNumberGrid campaign={c.id} total={c.total_numbers} numbers={rowsFree} selected={numbers}
              disabled={busy} limit={c.max_quantity} filter="available" target={null} onSelect={toggleNumber}/>
          </div> :
          <label>Números separados por vírgula<textarea required rows={2} placeholder="Ex. 003, 018, 042" className="w-full rounded-lg border p-2" value={manual} onChange={e=>setManual(e.target.value)}/></label>}
        {!auto && !available && <p role="status">Lista indisponível. Digite os números ou atualize a página.</p>}
        {available?.length===0 && <p role="status">Nenhuma cota disponível. Atualize a campanha para conferir.</p>}
        {!!available?.length && <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>{available.length} livres{!auto && !issue && ` · ${count} marcadas`}</span>
          {available.length<=c.max_quantity &&
            <button className="min-h-7 font-semibold underline" type="button" onClick={()=>{if(auto)setQty(available.length);else setManual(available.join(", "));}}>
              Selecionar todas
            </button>}
          {!auto && manual && <button type="button" className="min-h-7 underline" onClick={()=>setManual("")}>Limpar</button>}
        </div>}
        <div className="rounded-xl bg-muted p-3" aria-live="polite">
          {valid?<><strong>{count} × {raffleMoney(price.unit_price)} = {raffleMoney(price.total)}</strong>
            {price.discount>0 && <p>Desconto de {raffleMoney(price.discount)}</p>}</>:<p>{(!auto && issue) || (count===0 ? "Selecione as cotas para ver o total." : "Confira a quantidade e os limites da campanha.")}</p>}
        </div>
        {whatsapp && <label className="flex gap-2"><input type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/>Cliente autorizou o envio da reserva, lembrete, confirmação e prêmio pelo WhatsApp.</label>}
        <label className="flex gap-2"><input key={auto ? "auto-"+qty : manual} type="checkbox" required/>Conferi o cliente, o telefone e o total.</label>
        <Button type="submit" className="h-11" disabled={!valid||busy||available?.length===0}>{busy?"Reservando…":"Confirmar e gerar Pix"}</Button>
      </fieldset>
    </form>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;
}
