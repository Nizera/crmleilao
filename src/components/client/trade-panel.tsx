"use client";
import Link from "next/link";
import Image from "next/image";
import {lotImageUrl} from "@/lib/lots";
import {Package,ArrowLeftRight} from "lucide-react";
import {storeProductImageUrl} from "@/lib/store-presentation";
import {EnvelopeRewardPhoto} from "./envelope-reward-photo";
import {useRef,useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {toast} from "sonner";
import {changeTrade} from "@/app/actions/club-trades";
import {Button} from "@/components/ui/button";

type Media={lot?:string;player?:string;rarity?:string;store?:string;photo?:string};
function Photo({media}:{media?:Media}){
  const [failed,fail]=useState(false);
  const url=media?.lot?lotImageUrl(media.lot):media?.store?storeProductImageUrl(media.store):media?.photo;
  return <span className="relative mx-auto grid h-24 w-20 shrink-0 place-items-center overflow-hidden rounded-lg bg-black/5">
    {media?.player&&media.rarity?<EnvelopeRewardPhoto player={media.player} rarity={media.rarity} thumbnail width={68} height={92}/>:
      !failed&&url&&/^(https:\/\/|\/[^/])/.test(url)?<Image unoptimized src={url} alt="" fill className="object-contain" onError={()=>fail(true)}/>:<Package aria-label="Sem foto" className="opacity-50"/>}
  </span>;
}
type Item={media?:Media;item:string|null;listing:string|null;token:string|null;title:string;quantity:number;kind:string};
type Proposal={offered_media?:Media;wanted_media?:Media;id:string;day:string;outgoing:boolean;token:string|null;state:"accepted"|"declined"|"cancelled"|"pending";separated_at:string|null;offered:string;wanted:string;offered_qty:number;wanted_qty:number};
export type TradeData={day:string|null;items:Item[];trades:Proposal[]};
const states={accepted:"Aceita • separação pendente",declined:"Recusada",cancelled:"Cancelada",pending:"Aguardando resposta"};
const label=(i:Item)=>i.quantity+"× "+i.title+" · "+i.kind;
const alias=(token:string|null)=>token?"Colecionador #"+token.slice(0,8).toUpperCase():"Colecionador";
export function TradePanel({data,friend}:{data:TradeData;friend?:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [proposal,review]=useState<Proposal|null>(null);
  const router=useRouter();
  const [busy,start]=useTransition();
  const mine=data.items.filter(i=>i.item);
  const listed=mine.filter(i=>i.listing);
  const others=data.items.filter(i=>i.token&&(!friend||friend===i.token));
  function submit(form:FormData){
    start(async()=>{
      try{
        if(!await changeTrade(form))throw new Error();
        toast.success("Central de trocas atualizada.");
      }catch{toast.error("Não foi possível concluir. Confira disponibilidade, amizade, frete e prazo.")}
      router.refresh();
    });
  }
  function button(action:string,id:string,title:string){
    return <form action={submit}><input type="hidden" name="action" value={action}/><input type="hidden" name="id" value={id}/>
      <Button disabled={busy} size="sm" variant="outline">{title}</Button></form>;
  }
  return <section id="trocas" aria-busy={busy} className="grid min-w-0 scroll-mt-24 gap-4 rounded-2xl border p-4">
    <h2 className="text-xl font-bold">Central de trocas</h2>
    <p className="text-sm">As figurinhas recebidas vão para Minha Caixa e não contam para o álbum nem para as medalhas. Você mantém as descobertas que fez ao abrir seus pacotinhos.</p>
    <p className="text-sm">De terça a domingo, no horário de Brasília. Somente amigos veem os itens que você disponibilizar. Cada proposta troca uma linha inteira de cada caixa. O aceite é definitivo e muda os destinos automaticamente.</p>
    <p role="status">{busy?"Atualizando…":data.day?"Envio de "+data.day.split("-").reverse().join("/")+" • Exige frete pago dos dois lados":"Trocas fechadas. Reabrem na terça-feira."}</p>
    <dialog ref={dialog} onClose={()=>review(null)} aria-labelledby="confirm-trade" className="fixed inset-0 m-auto w-[min(94vw,460px)] rounded-3xl bg-background p-5 text-foreground backdrop:bg-black/70">
      <h3 id="confirm-trade" className="text-center text-xl font-bold">Confirmar troca</h3>
      {proposal&&<><p className="my-3 text-center">{alias(proposal.token)}</p>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center text-sm">
          <div className="grid gap-2 break-words"><strong>Você entrega</strong><Photo media={proposal.wanted_media}/>{proposal.wanted_qty}× {proposal.wanted}</div>
          <ArrowLeftRight aria-hidden/>
          <div className="grid gap-2 break-words"><strong>Você recebe</strong><Photo media={proposal.offered_media}/>{proposal.offered_qty}× {proposal.offered}</div>
        </div>
        <p className="my-4 text-sm">Fretes pagos. Ao confirmar, os itens mudam de destino automaticamente. Esta troca é definitiva.</p>
        <div className="flex flex-wrap justify-center gap-3"><Button variant="outline" onClick={()=>dialog.current?.close()}>Voltar</Button>
        <Button disabled={busy} onClick={()=>{const form=new FormData();form.set("action","accept");form.set("id",proposal.id);dialog.current?.close();submit(form)}}>Confirmar troca</Button></div>
      </>}
    </dialog>
    <h3 className="font-semibold">Propostas e histórico</h3>
    {!data.trades.length&&<p>Nenhuma proposta.</p>}
    {data.trades.map(t=>{
      const offered=t.offered_qty+"× "+t.offered,wanted=t.wanted_qty+"× "+t.wanted;
      return <article key={t.id} className="grid gap-2 border-t py-3 text-sm">
        <strong>{t.outgoing?"Para":"De"} {alias(t.token)} · {t.day.split("-").reverse().join("/")}</strong>
        <p>Você entrega {t.outgoing?offered:wanted}</p><p>Você recebe {t.outgoing?wanted:offered}</p>
        <p>{t.separated_at?"Separada pela equipe":states[t.state]}</p>
        {t.state==="pending"&&(t.outgoing?button("cancel",t.id,"Cancelar proposta"):
          <div className="flex flex-wrap gap-2"><Button disabled={busy} size="sm" onClick={()=>{review(t);dialog.current?.showModal()}}>Revisar e aceitar</Button>{button("decline",t.id,"Recusar")}</div>)}
      </article>;
    })}
    {data.day&&<>
      <h3 className="font-semibold">Minha vitrine de trocas</h3>
      {!mine.length&&<p>Sem itens disponíveis. Confira o pagamento, o frete e a data de envio. Itens com etiqueta não entram.</p>}
      {mine.map(i=><div key={i.item} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm">
        <Photo media={i.media}/>{label(i)}{i.listing?button("hide",i.listing,"Retirar da vitrine"):button("publish",i.item!,"Disponibilizar")}
      </div>)}
      <h3 className="font-semibold">Disponíveis com amigos</h3>
      {friend&&<Link className="underline" href="/painel/perfil?aba=trocas">Mostrar todos os amigos</Link>}
      {!others.length&&<p>Seus amigos ainda não disponibilizaram itens para este envio.</p>}
      {others.map(i=><form key={i.listing} action={submit} className="grid min-w-0 gap-2 border-t pt-3 text-sm">
        <Photo media={i.media}/><strong>{alias(i.token)} oferece {label(i)}</strong>
        <input type="hidden" name="action" value="offer"/><input type="hidden" name="other" value={i.listing!}/>
        {listed.length?<><select aria-label={"Oferecer em troca de "+i.title} name="id" required defaultValue="" className="w-full min-w-0 rounded-lg border bg-background p-2">
          <option disabled value="">Escolha o que você oferece</option>
          {listed.map(m=><option key={m.listing} value={m.listing!}>{label(m)}</option>)}
        </select><Button disabled={busy}>Enviar proposta</Button></>:<p>Disponibilize um item seu para propor a troca.</p>}
      </form>)}
    </>}
  </section>;
}
