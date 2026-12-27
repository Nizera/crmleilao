"use client";

import Link from "next/link";
import Image from "next/image";
import {useRouter} from "next/navigation";
import {useEffect} from "react";
import {ArrowLeftRight, UsersRound, ChevronRight, ShieldCheck, Pencil, BookOpen} from "lucide-react";
import {CollectorAvatar,useCollector} from "./collector-profile";
import {AlbumMedal} from "./album-medal";

export function ProfileHome({medal,trades,community,albums,code}:{
  medal?:string; trades:boolean; community:boolean; albums:boolean; code?:string;
}){
  const {appearance,name,ready}=useCollector();
  const router=useRouter();
  useEffect(()=>{
    const legacy=()=> {
      const section=location.hash.slice(1);
      if(["trocas","amigos","medalhas","vitrine"].includes(section))
        router.replace("/painel/perfil?aba="+section);
    };
    legacy();
    window.addEventListener("hashchange",legacy);
    return ()=>window.removeEventListener("hashchange",legacy);
  },[router]);
  if(!ready)return <p role="status">Carregando perfil…</p>;
  const shortcuts=[
    ...(community?[{title:"Amigos",icon:UsersRound,section:"amigos"}]:[]),
    ...(trades?[{title:"Trocas",icon:ArrowLeftRight,section:"trocas"}]:[])
  ];
  const links=[
    ...(albums?[{title:"Minhas medalhas",icon:BookOpen,href:"/painel/perfil?aba=medalhas"}]:[]),

    {title:"Privacidade e vitrine",icon:ShieldCheck,href:"/painel/perfil?aba=vitrine"}
  ];
  return <div className="grid gap-4">
    <section aria-label="Meu perfil" className="relative isolate overflow-hidden rounded-[26px] border border-[#c3a050] bg-[#04291f] p-5 text-center text-white shadow-md"
      style={{backgroundImage:"radial-gradient(ellipse at 50% 18%,#23694d,transparent 63%),repeating-linear-gradient(115deg,transparent 0 24px,#ffffff05 24px 26px)"}}>
      <div aria-hidden className="pointer-events-none absolute inset-1.5 rounded-[20px] border border-[#ecc678]/40"/>
      <Image src="/brand/crest-v2.webp" alt="" width={230} height={270} className="pointer-events-none absolute -right-14 -bottom-10 -z-10 -rotate-12 opacity-[.08]"/>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold tracking-widest text-[#ffda82]">OCDL {code&&" · #"+code}</span>
        <Link href="/painel/perfil?aba=editar" className="flex items-center gap-2 rounded-full border border-white/40 px-3 py-2 text-xs font-semibold hover:bg-white/15"><Pencil size={14}/>Editar perfil</Link>
      </div>
      <div className="relative mx-auto mt-1 mb-4 w-fit rounded-full border-2 border-[#f8cf76] p-1 shadow-lg">
        <CollectorAvatar look={appearance} name={name} size={96}/>
        {medal&&<Link className="absolute -right-5 -bottom-1" href="/painel/perfil?aba=medalhas" aria-label={"Medalha de "+medal}><AlbumMedal name={medal} className="size-14"/></Link>}
      </div>
      <h1 className="break-words text-2xl font-extrabold tracking-tight">{appearance.nickname.trim()||name}</h1>
      <p className="mt-1 mb-2 flex items-center justify-center gap-2 text-sm font-medium text-[#ffda82]">
        {appearance.badge&&<Image src="/club/seal.webp" alt="Eu faço parte" width={28} height={28}/>}
        {appearance.title?"Colecionador lendário":"Colecionador"}
      </p>
    </section>
    {shortcuts.length>0&&<nav aria-label="Comunidade" className="flex gap-3">
      {shortcuts.map(({section,title,icon:Icon})=><Link key={section} href={"/painel/perfil?aba="+section}
        className="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-2xl bg-[#ffcb12] py-5 font-bold text-[#14231e] transition-colors hover:bg-amber-300"><Icon size={22}/>{title}</Link>)}
    </nav>}
    {community&&!trades&&<div className="flex items-center gap-3 rounded-2xl bg-[#092e25] px-4 py-3 text-white">
      <ArrowLeftRight aria-hidden className="shrink-0 text-amber-300"/>
      <div><strong className="text-sm">Troca de figurinhas</strong><p className="text-xs text-amber-100">Em breve · Exclusiva para assinantes</p></div>
    </div>}
    <nav aria-label="Meu perfil" className="divide-y rounded-2xl border bg-card px-4">
      {links.map(({title,icon:Icon,href})=><Link key={href} href={href} className="flex items-center gap-3 py-3 font-semibold hover:underline">
        <span className="rounded-xl bg-[#e6f3eb] p-2.5 text-[#094c39]"><Icon size={20}/></span>{title}<ChevronRight className="ml-auto opacity-50" size={18}/>
      </Link>)}
    </nav>
  </div>;
}
