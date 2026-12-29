import Link from "next/link";
import {Copy, BookOpenCheck} from "lucide-react";
import type {DiscoveryStatus} from "@/lib/envelope-album";

export function DiscoveryBadge({status,extra=0,collectionOnly=false}:{collectionOnly?:boolean;status:DiscoveryStatus;extra?:number}){
  const fresh=status==="new";
  const Icon=fresh?BookOpenCheck:Copy;
  return <div role="status" className="grid justify-items-center gap-1">
    <b className={`inline-flex items-center justify-center gap-1 rounded-full px-3 py-1 text-xs ${fresh?"bg-[#f6cf63] text-[#302009]":"bg-[#d7ebff] text-[#133b63]"}`}>
      <Icon size={14} aria-hidden/>{fresh?(collectionOnly?"Nova na coleção":"Nova no álbum"):"Repetida"}
    </b>
    {extra>0&&<b className="text-xs">+ {extra} {extra===1?"repetida":"repetidas"}</b>}
  </div>;
}

export function DiscoveryLinks({edition,onViewAlbum}:{duplicate:boolean;edition?:string|null;onViewAlbum?:()=>void}){
  if(onViewAlbum)return <button type="button" className="py-3 text-sm font-semibold underline underline-offset-4" onClick={onViewAlbum}>Ver meu álbum</button>;
  const href="/painel/envelopes/album"+(edition?"?edicao="+encodeURIComponent(edition):"");
  return <div className="flex w-full flex-wrap items-center justify-center gap-x-5 text-sm font-semibold">
    <Link className="py-3 underline underline-offset-4" href={href}>Ver meu álbum</Link>
  </div>;
}
