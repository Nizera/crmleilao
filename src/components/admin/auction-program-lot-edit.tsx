"use client";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { updateAuctionProgramLot } from "@/app/actions/auction-programming";
import { pollOptionCents,type ProgramLot } from "@/lib/auction-programming";
import { LotPriceGuideHint } from "@/components/admin/lot-price-guide-hint";

// Editar lote ainda na fila (não abriu), mesmo com o leilão rodando.
// Inicial/incremento recalculam as opções da enquete mantendo a quantidade;
// o imediato, se existir, acompanha a última opção.
export function AuctionProgramLotEdit({programId,modality,lot}:{programId:string;modality:string;lot:ProgramLot}){
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false);
 const [title,setTitle]=useState(lot.title);
 const [start,setStart]=useState(String(lot.start_cents/100));
 const [increment,setIncrement]=useState(String(lot.increment_cents/100));
 const [optionsCount,setOptionsCount]=useState(String(lot.option_cents?.length??5));
 const [buyNow,setBuyNow]=useState(lot.buy_now_cents!==null);
 if(lot.execution_status!=="scheduled")return null;
 async function save(){
  const startCents=Math.round(Number(start)*100),incrementCents=Math.round(Number(increment)*100);
  if(!title.trim()||!(startCents>0)||startCents%100!==0||!(incrementCents>0)||incrementCents%100!==0){
   setError("Informe título e valores em reais inteiros, maiores que zero.");return;
  }
  const optionCents=modality==="poll"?pollOptionCents(startCents,incrementCents,Number(optionsCount)||5):null;
  const buyNowCents=buyNow?(optionCents?optionCents[optionCents.length-1]:startCents+4*incrementCents):null;
  setBusy(true);setError("");
  const result=await updateAuctionProgramLot(programId,lot.id,
   {title:title.trim(),startCents,incrementCents,buyNowCents,optionCents});
  setBusy(false);
  if(!result.ok){setError(result.error);return;}
  setDone(true);setOpen(false);
 }
 if(!open)return <span className="inline-flex items-center gap-2">
  <Button type="button" variant="outline" size="sm" onClick={()=>{setDone(false);setOpen(true);}}>
   <Pencil className="size-3.5"/>Editar lote</Button>
  {done&&<span role="status" className="text-xs text-emerald-600">Alteração enviada ao agente.</span>}
 </span>;
 const preview=modality==="poll"&&Number(start)>0&&Number(increment)>0
  ?pollOptionCents(Math.round(Number(start)*100),Math.round(Number(increment)*100),Number(optionsCount)||5).map(v=>v/100).join(" · "):null;
 return <div className="mt-2 grid gap-2 rounded-lg border bg-muted/30 p-3">
  <label className="grid gap-1 text-xs">Título
   <Input value={title} maxLength={160} onChange={e=>setTitle(e.target.value)}/></label>
  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
   <label className="grid gap-1 text-xs">Inicial (R$)
    <Input inputMode="numeric" value={start} onChange={e=>setStart(e.target.value)}/></label>
   <label className="grid gap-1 text-xs">Incremento (R$)
    <Input inputMode="numeric" value={increment} onChange={e=>setIncrement(e.target.value)}/></label>
   {modality==="poll"&&<label className="grid gap-1 text-xs">Opções
    <Input inputMode="numeric" value={optionsCount} onChange={e=>setOptionsCount(e.target.value)}/></label>}
   <label className="flex items-end gap-2 pb-2 text-xs">
    <input type="checkbox" checked={buyNow} onChange={e=>setBuyNow(e.target.checked)}/>Imediato na última opção</label>
  </div>
  <LotPriceGuideHint title={title} startCents={Math.round(Number(start)*100)||0} catalogoIds={lot.catalogo_ids??[]} onApply={cents=>setStart(String(cents/100))}/>
  {preview&&<p className="text-xs text-muted-foreground">Opções: {preview}</p>}
  {error&&<p role="alert" className="text-xs text-red-600">{error}</p>}
  <div className="flex gap-2">
   <Button type="button" size="sm" disabled={busy} onClick={()=>void save()}>{busy?"Salvando…":"Salvar alteração"}</Button>
   <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setOpen(false)}>Voltar</Button>
  </div>
 </div>;
}
