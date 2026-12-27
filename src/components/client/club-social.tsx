"use client";
import {AlbumMedal} from "./album-medal";
import Link from "next/link";
import {visitCollector} from "@/app/actions/club-trades";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {toast} from "sonner";
import {Button} from "@/components/ui/button";
import {setClubVisibility,friendAction,setFriendInvites,findPrivateFriend} from "@/app/actions/club";
import {ShowcaseCard} from "./collector-showcase";
import type {Showcase} from "@/app/actions/collector-showcase";
export function Visibility({visible,invites}:{visible:boolean;invites:boolean}){
 const [busy,start]=useTransition();
 const router=useRouter();
 return <section className="grid gap-3 rounded-xl border p-4" id="vitrine" style={{scrollMarginTop:96}}>
   <h2 className="font-semibold">Solicitações de amizade</h2>
   <p className="text-sm">Quem tiver seu código pode enviar um convite mesmo com a vitrine privada. Desativar novos convites mantém suas amizades atuais.</p>
   <Button variant="outline" disabled={busy} onClick={()=>start(async()=>{
     try{await setFriendInvites(!invites);router.refresh()}catch{toast.error("Não foi possível atualizar os convites.")}
   })}>{invites?"Pausar convites":"Permitir convites"}</Button>
   <h2 className="mt-3 border-t pt-4 font-semibold">Vitrine de conquistas · {visible?"Visível":"Privada"}</h2>
   <p className="text-sm">Com a vitrine ligada, outros clientes podem ver seu código, nível e itens equipados. Suas medalhas também aparecem. Foto e apelido só aparecem se você autorizar em Editar e personalizar perfil.</p>
   <Button disabled={busy} onClick={()=>start(async()=>{try{await setClubVisibility(!visible);router.refresh();}catch{toast.error("Falha ao atualizar.");}})}>{visible?"Ocultar vitrine":"Mostrar no ranking"}</Button>
 </section>;
}
export type SocialRow={token:string;relation:string;card:Showcase|null;invites?:boolean;nickname?:string;medal?:string};
export function Friends({rows,handle,tradeEnabled=false}:{rows:SocialRow[];handle?:string;tradeEnabled?:boolean}){
 const [busy,start]=useTransition();
 const router=useRouter();
 function button(id:string,action:string,label:string){
   return <Button size="sm" variant="outline" disabled={busy} onClick={()=>start(async()=>{try{if(!await friendAction(id,action))toast.error("Ação indisponível.");else{setMatch(null);toast.success(action==="invite"?"Convite enviado.":"Amizades atualizadas.");}router.refresh();}catch{toast.error("Falha ao atualizar.");}})}>{label}</Button>;
 }
 const [query,search]=useState("");
 const [group,filter]=useState("all");
 const [visit,setVisit]=useState<{token:string;photo:string;medals:string[]}|null>(null);
 const [match,setMatch]=useState<string|null>(null);
 const code=query.trim().replace(/^#/,"").toLowerCase();
 const exact=/^(?:[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(code);
 const entries:SocialRow[]=match&&match.startsWith(code)&&!rows.some(r=>r.token===match)
   ?[{token:match,relation:"",card:null},...rows]:rows;
 const shown=entries.filter(r=>(group==="all"||r.relation===group)&&
   ((r.nickname||"")+" "+r.token).toLowerCase().includes(query.trim().replace(/^#/,"").toLowerCase()));
 return <section id="amigos" className="grid min-w-0 scroll-mt-24 gap-3 rounded-2xl border p-4">
   <h2 className="font-bold">Amigos e colecionadores</h2>
   {handle&&<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#092e25] p-4 text-white">
     <span>Meu código <strong className="text-amber-200">#{handle.slice(0,8).toUpperCase()}</strong></span>
     <button className="rounded-full border px-3 py-2 text-xs" onClick={async()=>{
       try{await navigator.clipboard.writeText(handle);toast.success("Código completo copiado.")}
       catch{toast.error("Use o código exibido na tela.")}
     }}>Copiar código completo</button>
   </div>}
   <p className="text-sm">Busque pelo apelido público ou use o código exato de quem tem vitrine privada.</p>
   <form className="flex min-w-0 gap-2" onSubmit={e=>{
     e.preventDefault();
     if(!exact||busy)return;
     filter("all");
     if(rows.some(r=>r.token.startsWith(code)))return;
     start(async()=>{try{
       const token=await findPrivateFriend(code);
       setMatch(token);
       if(!token)toast.info("Código indisponível. Confira o código completo com seu amigo.");
     }catch{toast.error("Busca por código indisponível no momento.")}});
   }}>
     <input type="search" className="min-w-0 flex-1 rounded-xl border p-3" aria-label="Buscar colecionador" placeholder="Apelido ou código" value={query} onChange={e=>{search(e.target.value);setMatch(null)}}/>
     <Button type="submit" disabled={!exact||busy}>Buscar código</Button>
   </form>
   <div className="flex flex-wrap gap-2">{[["all","Todos"],["accepted","Amigos"],["incoming","Recebidos"],["outgoing","Enviados"],["blocked","Bloqueados"]].map(([key,label])=><button key={key} className="rounded-full border px-3 py-2 text-xs aria-pressed:bg-amber-300 aria-pressed:text-black" aria-pressed={group===key} onClick={()=>filter(key)}>{label}</button>)}</div>
   {busy&&<p role="status">Atualizando…</p>}
   {!shown.length&&<p>Nenhum colecionador encontrado.</p>}
   {shown.map(({token,relation,card,medal,nickname,invites})=><div key={token} className="grid gap-2 border-t pt-3">
     <button disabled={busy||!card} aria-expanded={visit?.token===token} className="flex items-center gap-2 text-left text-sm" onClick={()=>{
       if(visit?.token===token)return setVisit(null);
       setVisit(null);
       start(async()=>{try{const data=await visitCollector(token);if(!data)throw new Error();setVisit({token,...data})}catch{toast.error("Vitrine indisponível.")}});
     }}>
       {card&&medal&&<AlbumMedal name={medal} className="size-10"/>}
       <span className="flex-1 break-all"><strong>{nickname||"Colecionador"} #{token.slice(0,8).toUpperCase()}</strong><br/>
       {({accepted:"Amigo",incoming:"Convite recebido",outgoing:"Solicitação enviada",blocked:"Bloqueado"} as Record<string,string>)[relation]}</span>
       {card?(visit?.token===token?"Fechar":"Ver perfil"):"Privado"}
     </button>
     {card&&visit?.token===token&&<>
       <ShowcaseCard data={card} nickname={nickname} photo={visit.photo}/>
       <div className="flex flex-wrap justify-center gap-3">{visit.medals.map(name=><figure key={name} className="grid justify-items-center text-xs"><AlbumMedal name={name} className="size-16"/><figcaption>{name}</figcaption></figure>)}</div>
     </>}
     {tradeEnabled&&relation==="accepted"&&<Link className="text-sm font-semibold underline" href={"/painel/perfil?aba=trocas&amigo="+token}>Ver itens e propor troca</Link>}
     <div className="flex flex-wrap gap-2">
       {!relation&&invites!==false&&button(token,"invite","Adicionar amigo")}
       {relation==="incoming"&&button(token,"accept","Aceitar")}
       {relation&&relation!=="blocked"&&button(token,"remove",relation==="incoming"?"Recusar":relation==="accepted"?"Remover amigo":"Cancelar convite")}
       {relation==="blocked"?button(token,"unblock","Desbloquear"):button(token,"block","Bloquear")}
     </div>
   </div>)}
 </section>;
}
