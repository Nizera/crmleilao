"use client";

import {useRef,useState} from "react";
import Image from "next/image";
import Link from "next/link";
import {AlbumMedal} from "./album-medal";
import {LockKeyhole, Medal} from "lucide-react";
import {colors,type Album} from "@/lib/envelope-album";
import {envelopePackImage} from "@/lib/envelope-pack-image";
import {EnvelopeRewardPhoto} from "./envelope-reward-photo";

const filters=["Todas","Faltam","Obtidas","Repetidas"];
export function EnvelopeAlbums({albums,initial=0,simulation=false}:{albums:Album[];initial?:number;simulation?:boolean}){
  const preview=useRef<HTMLDialogElement>(null);
  const [selected,select]=useState(initial);
  const [filter,setFilter]=useState("Todas");
  const [color,setColor]=useState("");
  const album=albums[selected]??albums[0];
  if(!album)return <p>Nenhuma edição disponível.</p>;
  const cards=album.cards.filter(c=>(!color||c.rarity===color)&&
    (filter==="Todas" || (filter==="Faltam"? !c.count : c.count>=(filter==="Repetidas"?2:1))));
  return <div className="grid gap-5">
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {albums.map((a,i)=><button key={a.id} aria-pressed={album.id===a.id}
        className="flex items-center gap-2 rounded-xl border p-2 text-left text-sm aria-pressed:border-ouro aria-pressed:bg-ouro/10 focus-visible:outline-2"
        onClick={()=>{select(i);setFilter("Todas");setColor("")}}>
        <Image src={envelopePackImage(a.image)} alt="" width={52} height={74} className="w-10 sm:w-14"/>
        <span><strong>{a.name}</strong><span className="block tabular-nums">{a.owned} / {a.cards.length}</span></span>
      </button>)}
    </div>
    <section className="rounded-2xl bg-[#092e25] p-5 text-white">
      <div className="flex items-center justify-between gap-3">
        <div><h2 className="text-xl font-bold">{album.name}</h2>
          <p className="text-sm">{album.owned} de {album.cards.length} • Faltam {album.cards.length-album.owned} • {album.extras} repetidas</p></div>
        <button type="button" aria-haspopup="dialog" aria-label={"Ver medalha de "+album.name}
          onClick={()=>preview.current?.showModal()}
          className="relative shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-amber-300">
          <AlbumMedal name={album.name} className="size-20 sm:size-24"/>
          {!album.complete&&<LockKeyhole aria-hidden className="absolute right-0 bottom-0 size-7 rounded-full border border-amber-300 bg-[#092e25] p-1 text-amber-200"/>}
        </button>
        <dialog ref={preview} aria-labelledby="medal-title"
          className="fixed inset-0 m-auto w-[min(90vw,400px)] rounded-3xl border border-amber-200/40 bg-[#092e25] p-6 text-center text-white backdrop:bg-black/75">
          <h3 id="medal-title" className="text-xl font-bold">Medalha de {album.name}</h3>
          <AlbumMedal name={album.name} className="mx-auto my-5 size-[min(65vw,40dvh,280px)]"/>
          <p className="text-amber-100">{simulation?"Simulação ADM · ":""}{album.complete?"Medalha conquistada!":"Complete o álbum para desbloquear esta medalha."}</p>
          <form method="dialog"><button className="mt-5 rounded-full bg-amber-300 px-8 py-2 font-bold text-black">Fechar</button></form>
        </dialog>
      </div>
      <progress aria-label="Progresso da edição" className="my-3 h-2 w-full accent-amber-400" value={album.owned} max={album.cards.length||1}/>
      <p className="text-sm text-amber-100">{album.complete?(simulation?"Edição completa! Medalha de teste desbloqueada.":"Edição completa! Sua medalha está no perfil."):"Abra todas as variantes desta edição para ganhar a medalha."}</p>
    </section>
    <div className="flex flex-wrap items-center gap-2">
      {filters.map(f=><button key={f} onClick={()=>setFilter(f)} aria-pressed={filter===f}
        className="rounded-full border px-3 py-2 text-sm aria-pressed:bg-foreground aria-pressed:text-background">{f}</button>)}
      <select className="rounded-lg border bg-background p-2 text-sm" aria-label="Raridade" value={color} onChange={e=>setColor(e.target.value)}>
        <option value="">Todas as raridades</option>{colors.map(c=><option key={c}>{c}</option>)}
      </select>
    </div>
    <p role="status" className="text-sm">{cards.length?cards.length+" figurinhas":"Nenhuma figurinha neste filtro."}</p>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-6">
      {cards.map(c=><article key={album.id+c.id} className="relative rounded-xl border bg-card p-2">
        <div className={"relative aspect-[3/4] [&_img]:size-full [&_img]:object-contain "+(!c.count?"opacity-25 grayscale":"")}>
          <EnvelopeRewardPhoto player={c.player} rarity={c.rarity} thumbnail width={256} height={340}/>
        </div>
        <span className="absolute top-2 left-2 rounded bg-black/85 px-2 py-1 text-xs text-white">#{String(c.number).padStart(3,"0")}</span>
        <h3 className="mt-2 text-sm font-semibold">{c.player}</h3>
        <p className="text-xs">{c.rarity} · {c.count?c.count+"× obtida":"Falta"}</p>
      </article>)}
    </div>
    {!simulation&&<Link className="flex items-center gap-2 underline" href="/painel/perfil?aba=medalhas"><Medal size={18}/> Ver minhas medalhas</Link>}
  </div>;
}
