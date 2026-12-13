"use client";
import { useState } from "react";
import { CheckCircle2,ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { approveAuctionPoll } from "@/app/actions/auction-programming";
import { approvalStateOf,canRequestPollApproval,pollTallyReady,type AuctionProgram } from "@/lib/auction-programming";
import { formatBRL } from "@/lib/lots";

// Apuração da enquete na tela ao vivo: líder de cada lote e o botão que
// aprova a apuração. Aprovar enfileira o comando para o agente; é ele que
// fecha os lotes e lança os ganhadores no CRM (aguardando pagamento).
export function AuctionPollApproval({program,canEdit}:{program:AuctionProgram;canEdit:boolean}){
 const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[sent,setSent]=useState(false);
 if(program.modality!=="poll")return null;
 const state=approvalStateOf(program);
 const lots=program.auction_program_lots;
 const ready=pollTallyReady(lots);
 const issues=lots.reduce((sum,l)=>sum+(l.poll_issues??0),0);
 const show=state!=="none"||lots.some(l=>["review","closed"].includes(l.execution_status));
 if(!show)return null;
 async function approve(){
  setBusy(true);setError("");
  const result=await approveAuctionPoll(program.id);
  setBusy(false);setConfirm(false);
  if(!result.ok){setError(result.error);return;}
  setSent(true);
 }
 return <section className="grid gap-3 rounded-xl border-2 border-amber-400 bg-card p-5">
  <div className="flex flex-wrap items-center justify-between gap-3">
   <h2 className="flex items-center gap-2 text-xl font-semibold"><ClipboardCheck className="size-5 text-ouro-ink"/>Apuração da enquete</h2>
   {state==="approved"&&<span role="status" className="flex items-center gap-1 text-sm font-semibold text-emerald-600"><CheckCircle2 className="size-4"/>Apuração aprovada</span>}
   {(state==="requested"||sent)&&state!=="approved"&&<span role="status" className="text-sm font-semibold text-amber-600 dark:text-amber-400">Aprovação enviada — aguardando o agente</span>}
  </div>
  <ul className="grid gap-1 text-sm">
   {lots.map(l=><li key={l.id} className="flex flex-wrap justify-between gap-2 border-b border-border/60 py-1 last:border-0">
    <span>Lote {String(l.position).padStart(2,"0")} · {l.title}</span>
    <span>{l.execution_status==="cancelled"?"Cancelado":l.leader_cents?`${l.leader_label?`final ${l.leader_label} · `:""}${formatBRL(l.leader_cents/100)}`:"Sem arremate"}{(l.poll_issues??0)>0?` · ${l.poll_issues} pendência(s)`:""}</span>
   </li>)}
  </ul>
  {program.error_code&&state==="none"&&<p role="alert" className="text-sm text-destructive">{program.error_code}</p>}
  {canEdit&&canRequestPollApproval(program)&&state!=="requested"&&!sent&&(
   confirm
    ?<div className="flex flex-wrap items-center gap-3"><p className="text-sm">Aprovar a apuração e lançar os ganhadores no CRM aguardando pagamento?</p>
      <Button disabled={busy} onClick={()=>void approve()}><CheckCircle2 className="size-4"/>Confirmar aprovação</Button>
      <Button disabled={busy} variant="outline" onClick={()=>setConfirm(false)}>Voltar</Button></div>
    :<div className="flex flex-wrap items-center gap-3">
      <Button disabled={!ready} onClick={()=>setConfirm(true)}><ClipboardCheck className="size-4"/>Aprovar apuração</Button>
      {!ready&&<span className="text-sm text-muted-foreground">{issues>0?`Resolva as ${issues} pendência(s) da apuração antes de aprovar.`:"Aguardando o encerramento e a apuração de todos os lotes."}</span>}
     </div>)}
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </section>;
}
