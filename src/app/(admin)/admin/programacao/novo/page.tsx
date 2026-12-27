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
  const presetLot=codigo&&formato==="legends"?await getVariedade(codigo)??undefined:undefined;
  const presetLotTitle=goldItem?goldCrumpleTitle(goldItem):item?prizmTitle(item):undefined;
  return <AuctionProgramForm defaultIncrement={settings.bid_increment} initialDate={await programInitialDate()} presetLotTitle={presetLotTitle} presetLot={presetLot}/>;
}
