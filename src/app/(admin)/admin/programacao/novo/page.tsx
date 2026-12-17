import { requireAdmin,getAppSettings } from "@/lib/dal";
import { AuctionProgramForm } from "@/components/admin/auction-program-form";
import { programInitialDate } from "@/lib/auction-programming-server";
import { PRIZM_CATALOG, prizmTitle } from "@/lib/prizm-catalog";
export const metadata={title:"Novo leilão"};
export default async function Page({searchParams}:{searchParams:Promise<{catalogo?:string|string[]}>}){
  const {profile}=await requireAdmin();
  if(profile.role==="viewer")return <p className="p-6">Seu acesso é somente leitura.</p>;
  const {settings}=await getAppSettings();
  const params=await searchParams;
  const codigo=Array.isArray(params.catalogo)?params.catalogo[0]:params.catalogo;
  const item=codigo?PRIZM_CATALOG.find(i=>i.codigo===codigo.toUpperCase()):undefined;
  return <AuctionProgramForm defaultIncrement={settings.bid_increment} initialDate={await programInitialDate()} presetLotTitle={item?prizmTitle(item):undefined}/>;
}
