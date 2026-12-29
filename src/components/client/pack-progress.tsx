"use client";
import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import {AlbumMedal,albumMedalImage} from "./album-medal";
import {BookOpen,ChevronRight,Share2} from "lucide-react";
import {changeTrade,displayAlbumMedal} from "@/app/actions/club-trades";
import {openingExtras} from "@/app/actions/envelope-extras";
import {playClub} from "@/app/actions/club";
import type {PackResult} from "@/lib/envelope-album";

async function shareMedal(name:string,handle?:string|null){
  const canvas=document.createElement("canvas");
  canvas.width=1080;canvas.height=1920;
  const ctx=canvas.getContext("2d")!;
  const bg=ctx.createRadialGradient(540,780,10,540,940,1100);
  bg.addColorStop(0,"#214c39");bg.addColorStop(1,"#050e0d");
  ctx.fillStyle=bg;ctx.fillRect(0,0,1080,1920);
  ctx.textAlign="center";ctx.strokeStyle="#edc467";ctx.lineWidth=4;ctx.strokeRect(48,48,984,1824);
  const line=(value:string,y:number,size:number,color="#ffda78")=>{
    ctx.fillStyle=color;ctx.font="bold "+size+"px Arial";ctx.fillText(value,540,y,920);
  };
  line("OS CARAS DAS LEGENDS",325,46);
  const crest=new Image();const src=albumMedalImage(name);crest.src=src??"/brand/crest-v2.webp";await crest.decode();
  ctx.beginPath();ctx.arc(540,760,260,0,Math.PI*2);ctx.stroke();
  if(src)ctx.drawImage(crest,300,520,480,480);
  else ctx.drawImage(crest,380,575,320,370);
  line("ÁLBUM COMPLETO",1210,82);line(name,1340,92,"white");
  if(handle)line("Colecionador #"+handle.slice(0,8).toUpperCase(),1570,40,"white");
  const file=await new Promise<File>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(new File([blob],"ocdl.png",{type:"image/png"})):reject()));
  if(navigator.canShare?.({files:[file]}))await navigator.share({files:[file]});
  else {
    const a=document.createElement("a");a.href=URL.createObjectURL(file);a.download=file.name;
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  }
}

export function PackProgress({result,name,fresh,duplicate,onViewAlbum}:{
  result:PackResult;name:string;fresh:number;duplicate:boolean;onViewAlbum?:()=>void;
}){
  const {progress,unitId,edition}=result;
  const [extras,setExtras]=useState<Awaited<ReturnType<typeof openingExtras>>>();
  const [message,notify]=useState("");
  const [pending,setPending]=useState(false);
  const [earned,setEarned]=useState(false);
  const [equipped,setEquipped]=useState(false);
  const medal=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!unitId||onViewAlbum)return;
    let alive=true;
    openingExtras(unitId,duplicate).then(data=>{if(alive)setExtras(data);}).catch(()=>{if(alive)setExtras(null);});
    return ()=>{alive=false;};
  },[unitId,duplicate,onViewAlbum]);
  const complete=progress&&progress.total>0&&progress.owned===progress.total&&fresh>0;
  useEffect(()=>{if(complete)medal.current?.focus();},[complete]);
  const trade=extras?.trade,mission=extras?.mission;
  async function run(action:()=>Promise<string>){
    if(pending)return;
    setPending(true);notify("");
    try{notify(await action());}catch(e){
      if(!(e instanceof Error&&e.name==="AbortError"))notify("Não foi possível concluir. Tente novamente.");
    }finally{setPending(false);}
  }
  const label=<><BookOpen size={17}/> Ver álbum <ChevronRight size={16}/></>;
  return <section className="room-progress">
    {progress&&progress.total>0&&<>
      <div className="room-stats"><strong>Álbum {name}</strong>
        <b>{fresh>0&&progress.owned>=fresh? (progress.owned-fresh)+" → ":""}{progress.owned} / {progress.total}</b></div>
      <div className="room-track" role="progressbar" aria-label="Figurinhas descobertas" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.owned}>
        <i style={{width:progress.owned/progress.total*100+"%",backgroundSize:"100% 100%",
          animation:fresh?"room-grow .85s both":"none",transform:"scaleX("+Math.max(0,1-fresh/Math.max(1,progress.owned))+")"}}/>
      </div>
    </>}
    {complete&&<div ref={medal} tabIndex={-1} className="room-medal">
      <AlbumMedal name={name} className="size-28"/><h3>Álbum completo!</h3>
      <span>{onViewAlbum?"Medalha de teste":"Medalha conquistada"} · {name}</span>
      {extras&&edition&&<button disabled={pending||equipped} onClick={()=>run(async()=>{
        const form=new FormData();form.set("edition",edition);await displayAlbumMedal(form);setEquipped(true);return "Medalha exibida no perfil.";
      })}>{equipped?"No perfil":"Exibir no perfil"}</button>}
      {!onViewAlbum&&<button disabled={pending} onClick={()=>run(async()=>{await shareMedal(name,extras?.handle);return "";})}><Share2 size={16}/> Compartilhar conquista</button>}
    </div>}
    <div className="room-links">
      {edition==="ano-novo"?<span>Salva na sua coleção de Ano Novo</span>:onViewAlbum?<button onClick={onViewAlbum}>{label}</button>:<Link href={"/painel/envelopes/album?edicao="+encodeURIComponent(edition??"")}>{label}</Link>}
      {trade&&<Link href="/painel/perfil?aba=trocas#trocas">Central de trocas</Link>}
      {mission&&!earned&&<button disabled={pending} onClick={()=>run(async()=>{
        const answer=await playClub(mission.season,"mission","discovery");
        if(answer==="ok"||answer==="duplicate")setEarned(true);
        return answer==="ok"?"Missão de abertura concluída!":answer==="duplicate"?"Missão já concluída.":"Confira a missão no passe.";
      })}>Verificar missão · até {mission.xp} XP</button>}
    </div>
    {trade&&<div className="room-trade">
      {trade.reason??(trade.listed?"Disponível para seus amigos.":<button disabled={pending} onClick={()=>run(async()=>{
        const form=new FormData();form.set("action","publish");form.set("id",trade.item!);
        if(!await changeTrade(form))return "Confira a disponibilidade na Central.";
        setExtras({...extras!,trade:{...trade,listed:true}});return "Publicada para seus amigos.";
      })}>Disponibilizar esta cópia para troca</button>)}
      {trade.friends>0&&<p>{trade.friends===1?"1 amigo tem":trade.friends+" amigos têm"} itens para trocar.</p>}
      {trade.suggestion&&<Link href="/painel/perfil?aba=trocas#trocas">Ver oferta · {trade.suggestion.title}</Link>}
      <p>Figurinhas recebidas em trocas não completam o álbum.</p>
    </div>}
    {message&&<p role="status">{message}</p>}
  </section>;
}
