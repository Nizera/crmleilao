"use client";
import { useEffect,useState } from "react";
import Link from "next/link";
import { Radio } from "lucide-react";
import { AuctionProgramPauseControl } from "@/components/admin/auction-program-pause-control";
import { PAUSE_LABELS,PROGRAM_LABELS,pauseStateOf,programShowsOnDashboard,type LiveAuctionProgram } from "@/lib/auction-programming";

// Cartão do dashboard: só aparece com o leilão do agente rolando
// (em andamento ou pausado). Atualiza sozinho para aparecer/sumir e
// refletir pausa/retomada feitas na tela ao vivo da Programação.
export function AuctionLiveCard({initial,canEdit}:{initial:LiveAuctionProgram|null;canEdit:boolean}){
 const [program,setProgram]=useState<LiveAuctionProgram|null>(initial);
 useEffect(()=>{let stopped=false;let inflight=false;const controller=new AbortController();
  async function refresh(){if(document.hidden||inflight)return;inflight=true;
   try{const r=await fetch("/api/admin/auction-programs",{cache:"no-store",signal:controller.signal});if(!r.ok)throw new Error();
    const next=await r.json();if(!Array.isArray(next.programs))throw new Error();
    const live=next.programs.find((p:LiveAuctionProgram)=>programShowsOnDashboard(p))??null;
    if(!stopped)setProgram(live?{...live,pause_state:pauseStateOf(live)}:null);
   }catch{/* mantém o último estado recebido */}finally{inflight=false;}}
  const interval=setInterval(()=>void refresh(),5000);
  const visible=()=>void refresh();document.addEventListener("visibilitychange",visible);
  return()=>{stopped=true;controller.abort();clearInterval(interval);document.removeEventListener("visibilitychange",visible);};
 },[]);
 if(!program)return null;
 const state=pauseStateOf(program);
 return <section aria-label="Leilão do agente ao vivo" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border-2 border-amber-400 bg-card p-5">
  <div className="grid gap-1">
   <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-ouro-ink"><Radio className="size-4"/>Leilão do agente ao vivo</p>
   <h3 className="text-lg font-semibold">{program.title}</h3>
   <p className="text-sm text-muted-foreground">{PROGRAM_LABELS[program.status]??program.status}{state!=="running"?` · ${PAUSE_LABELS[state]}`:""} · <Link href={`/admin/programacao/${program.id}`} className="underline">Abrir tela ao vivo</Link></p>
  </div>
  <AuctionProgramPauseControl program={program} canEdit={canEdit}/>
 </section>;
}
