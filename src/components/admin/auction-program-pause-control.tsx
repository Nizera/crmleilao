"use client";
import { useState } from "react";
import { Pause,Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { setAuctionProgramPaused } from "@/app/actions/auction-programming";
import { PAUSE_LABELS,canToggleProgramPause,nextPauseAction,pauseStateOf,type ProgramPauseState } from "@/lib/auction-programming";

export type PauseProgramRef={id:string;status:string;pause_state?:string|null};

// Estado da pausa + botão Pausar/Retomar com confirmação simples.
// Usado na tela ao vivo da Programação e no cartão do dashboard, sempre
// com a mesma ação (comando pause/resume na fila do agente).
export function AuctionProgramPauseControl({program,canEdit,onChanged}:{program:PauseProgramRef;canEdit:boolean;onChanged?:()=>void}){
 const serverState=pauseStateOf(program);
 // Override otimista vale só até o polling trazer o estado do servidor.
 const [override,setOverride]=useState<{programId:string;from:ProgramPauseState;to:ProgramPauseState}|null>(null);
 const [confirmAction,setConfirmAction]=useState<"pause"|"resume"|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 if(!canToggleProgramPause(program))return null;
 const state=override&&override.programId===program.id&&override.from===serverState?override.to:serverState;
 const action=nextPauseAction({pause_state:state});
 const pausing=action==="pause";
 const confirm=confirmAction===action;
 async function toggle(){
  setBusy(true);setError("");
  const result=await setAuctionProgramPaused(program.id,pausing);
  setBusy(false);setConfirmAction(null);
  if(!result.ok){setError(result.error);return;}
  setOverride({programId:program.id,from:serverState,to:pausing?"pausing":"resuming"});
  onChanged?.();
 }
 return <div className="grid justify-items-start gap-2">
  <div className="flex flex-wrap items-center gap-3">
   {state!=="running"&&<span role="status" className="rounded-full border border-amber-500/50 bg-amber-500/10 px-3 py-1 text-sm font-semibold text-amber-700 dark:text-amber-300">{PAUSE_LABELS[state]}</span>}
   {canEdit&&(confirm
    ?<><span className="text-sm">{pausing?"Confirmar pausa deste leilão?":"Confirmar retomada deste leilão?"}</span>
      <Button disabled={busy} variant={pausing?"destructive":"default"} onClick={()=>void toggle()}>{pausing?<Pause className="size-4"/>:<Play className="size-4"/>}{pausing?"Confirmar pausa":"Confirmar retomada"}</Button>
      <Button disabled={busy} variant="outline" onClick={()=>setConfirmAction(null)}>Voltar</Button></>
    :<Button variant={pausing?"outline":"default"} onClick={()=>setConfirmAction(action)}>{pausing?<Pause className="size-4"/>:<Play className="size-4"/>}{pausing?"Pausar leilão":"Retomar leilão"}</Button>)}
  </div>
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </div>;
}
