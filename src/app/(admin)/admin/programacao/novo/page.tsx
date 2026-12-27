import { requireAdmin,getAppSettings,getVariedade } from "@/lib/dal";
import { AuctionProgramForm } from "@/components/admin/auction-program-form";
import { programInitialDate } from "@/lib/auction-programming-server";
import { PRIZM_CATALOG, prizmTitle } from "@/lib/prizm-catalog";
import { GOLD_CRUMPLE_CATALOG, goldCrumpleTitle } from "@/lib/gold-crumple-catalog";
export const metadata={title:"Novo leilão"};
export default async function Page({searchParams}:{searchParams:Promise<{catalogo?:string|string[];formato?:string|string[]}>}){
  const {profile}=await requireAdmin();
  if(profile.role==="viewer")return <p className="p-6">Seu acesso é somente leitura.</p>;
  const {settings}=await getAppSettings();
  const params=await searchParams;
  const codigo=Array.isArray(params.catalogo)?params.catalogo[0]:params.catalogo;
  const formato=Array.isArray(params.formato)?params.formato[0]:params.formato;
  const isGold=formato==="gold_crumple"||formato==="gold-crumple"||formato==="gold";
  const goldItem=codigo&&isGold?GOLD_CRUMPLE_CATALOG.find(i=>i.codigo===codigo.toUpperCase()):undefined;
  const item=codigo&&!isGold&&formato!=="legends"?PRIZM_CATALOG.find(i=>i.codigo===codigo.toUpperCase()):undefined;
  // "Montar lote" do Estoque: Prizm/Gold entram com foto do catálogo e o
  // código do item, para o salvamento ligar ao estoque e reservar o saldo.
  const presetCatalogo=goldItem?{title:goldCrumpleTitle(goldItem),startCents:500,
      imagePath:goldItem.imagem?`catalogo/gold-crumple/${goldItem.codigo}.webp`:null,
      catalogoCodigos:[{formato:"gold_crumple" as const,codigo:goldItem.codigo}]}
    :item?{title:prizmTitle(item),startCents:500,
      imagePath:item.imagem?`catalogo/prizm/${item.codigo}.webp`:null,
      catalogoCodigos:[{formato:"prizm" as const,codigo:item.codigo}]}
    :undefined;
  const presetLot=codigo&&formato==="legends"?await getVariedade(codigo)??undefined:presetCatalogo;
  return <AuctionProgramForm defaultIncrement={settings.bid_increment} initialDate={await programInitialDate()} presetLot={presetLot}/>;
}
