import {ProfileHome} from "@/components/client/profile-home";
import {ArrowLeft,LockKeyhole} from "lucide-react";
import {clubEnabled,clubState} from "@/lib/club-server";
import {socialDirectory} from "@/lib/social-directory";
import {Friends,Visibility} from "@/components/client/club-social";
import { notFound } from "next/navigation";
import { CollectorEditor } from "@/components/client/collector-editor";
import { ShowcaseSettings } from "@/components/client/collector-showcase";
import { myShowcase } from "@/app/actions/collector-showcase";
import {myAlbums,myParticipation} from "@/lib/envelope-album-server";
import {clubAccount} from "@/lib/club-server";
import {TradePanel} from "@/components/client/trade-panel";
import {AlbumMedal} from "@/components/client/album-medal";
import {displayAlbumMedal} from "@/app/actions/club-trades";
import Link from "next/link";
async function CollectionProfile(){
  const albums=await myAlbums().catch(()=>null);
  const participation=await myParticipation().catch(()=>null);
  const medals=[...(albums?.filter(a=>a.complete)??[]),...(participation?[participation]:[])];
  const equipped=clubEnabled && process.env.CLUB_TRADE_ROUTES==="true"
    ? await clubAccount().then(({db,id})=>db.from("club_profiles").select("album_medal").eq("customer_id",id).maybeSingle()) : null;
  const selected=medals.find(a=>a.name===equipped?.data?.album_medal)?.name;
  return <>
    {albums?.length||participation?<section id="medalhas" className="grid scroll-mt-24 gap-4 rounded-2xl border p-4">
      <h2 className="font-bold">Medalhas dos pacotinhos</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{participation&&<article className="flex flex-col items-center justify-center gap-2 rounded-xl bg-[#0b183d] p-3 text-center text-white">
        <AlbumMedal name={participation.name} className="size-20"/>
        <strong>Virada 2027</strong><span className="text-xs text-amber-100">Participante · {selected===participation.name?"Em destaque":"Conquistada"}</span>
      </article>}{albums?.map(a=><article key={a.id} className="flex flex-col items-center gap-2 rounded-xl bg-[#092e25] p-3 text-center text-white">
        <Link className="flex w-full flex-1 flex-col items-center gap-2" href={"/painel/envelopes/album?edicao="+encodeURIComponent(a.id)}>
          <span className="relative"><AlbumMedal name={a.name} className={"size-20 "+(a.complete?"":"brightness-60 grayscale-50")}/>{!a.complete&&<LockKeyhole aria-hidden className="absolute bottom-0 right-0 size-6 rounded-full bg-black p-1 text-amber-200"/>}</span>
          <strong className="text-sm">{a.name}</strong>
          <span className="mt-auto text-xs text-amber-100">{a.complete?(selected===a.name?"Em destaque":"Conquistada"):"Bloqueada · "+a.owned+"/"+a.cards.length}</span>
          <progress className="h-1.5 w-full accent-amber-400" aria-label={a.name} value={a.owned} max={a.cards.length||1}/>
        </Link>
        {!a.complete&&a.active&&<Link className="rounded-full bg-amber-300 px-3 py-2 text-xs font-bold text-black" href={"/painel/envelopes?modo=real&edicao="+encodeURIComponent(a.id)} aria-label={"Ver pacotinho "+a.name}>Ver pacotinho</Link>}
      </article>)}</div>
      {equipped&&!equipped.error&&(medals.length>0||equipped.data?.album_medal)&&<form action={displayAlbumMedal} className="flex flex-wrap items-center gap-3">
        <select name="edition" aria-label="Medalha na vitrine" className="rounded-lg border bg-background p-2" defaultValue={medals.find(a=>a.name===equipped.data?.album_medal)?.id??""}>
          <option value="">Sem medalha em destaque</option>
          {medals.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button className="underline">Salvar na vitrine</button>
      </form>}
      <Link href="/painel/envelopes/album" className="underline">Abrir meus álbuns</Link>
    </section>:albums===null?<p role="alert">Medalhas indisponíveis no momento.</p>:<p>Nenhuma edição disponível.</p>}
  </>;
}

async function Trades({friend}:{friend?:string}){
  if(process.env.SUBSCRIBER_TRADES_RELEASED!=="true"||process.env.CLUB_TRADE_ROUTES!=="true")return null;
  const {db,id}=await clubAccount();
  const {data,error}=await db.rpc("club_trade_panel",{p_me:id});
  return <>
    {error||!data?<p role="alert">Central de trocas indisponível. Tente novamente.</p>:<TradePanel data={data} friend={friend}/>}</>;
}

export const metadata = { title: "Meu perfil" };

const sections = {
  amigos:"Meus amigos", trocas:"Minhas trocas", editar:"Editar perfil",
  medalhas:"Minhas medalhas", vitrine:"Privacidade e vitrine"
};

type Params={aba?:string;amigo?:string};

export default async function ProfilePage({searchParams}:{searchParams:Promise<Params>}) {
  if(!clubEnabled&&process.env.NODE_ENV!=="development")notFound();
  const {aba,amigo}=await searchParams;
  const section=aba??(amigo?"trocas":"");
  const trades=clubEnabled&&process.env.SUBSCRIBER_TRADES_RELEASED==="true"&&process.env.CLUB_TRADE_ROUTES==="true";
  const title=Object.hasOwn(sections,section)?sections[section as keyof typeof sections]:null;
  const back=title?"/painel/perfil":"/painel";
  return <div key={section} className="grid min-w-0 gap-4">
    <Link href={back} className="flex w-fit items-center gap-2 py-1 text-sm font-medium"><ArrowLeft size={17}/>{title?"Voltar ao perfil":"Voltar ao painel"}</Link>
    {title&&<h1 className="text-2xl font-bold tracking-tight">{title}</h1>}
    <ProfileSection section={title?section:""} friend={amigo} trades={trades}/>
  </div>;
}

async function ProfileSection({section,friend,trades}:{section:string;friend?:string;trades:boolean}){
  if(section==="medalhas")return <CollectionProfile/>;
  if(section==="trocas"){
    if(trades)return <Trades friend={friend}/>;
    return <p>Em breve, a troca de figurinhas será exclusiva para assinantes.</p>;
  }
  const profile=clubEnabled?(await clubState()).profile:null;
  const visible=Boolean(profile?.visible);
  if(section==="vitrine")return clubEnabled?<Visibility invites={profile?.receive_invites!==false} visible={visible}/>:<ShowcaseSettings initial={await myShowcase()}/>;
  if(section==="amigos"){
    const rows=clubEnabled?await socialDirectory():null;
    return rows?<Friends tradeEnabled={trades} rows={rows} handle={profile?.handle}/>:<p role="alert">Não foi possível carregar os amigos. Atualize a página.</p>;
  }
  const equipped=profile&&process.env.CLUB_TRADE_ROUTES==="true"
    ? await clubAccount().then(({db,id})=>db.from("club_profiles").select("album_medal").eq("customer_id",id).maybeSingle()) : null;
  const albums=await myAlbums().catch(()=>null);
  const medal=equipped?.data?.album_medal==="Virada 2027"?(await myParticipation().catch(()=>null))?.name:albums?.find(a=>a.complete&&a.name===equipped?.data?.album_medal)?.name;
  if(section==="editar")return <CollectorEditor medal={medal}/>;
  return <ProfileHome medal={medal} code={profile?.handle?.slice(0,8).toUpperCase()} community={clubEnabled}
    trades={trades} albums={albums===null||albums.length>0||!!(await myParticipation().catch(()=>null))}/>;
}
