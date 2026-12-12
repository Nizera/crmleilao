import { requireAdmin,getAppSettings } from "@/lib/dal";
import { AuctionProgramForm } from "@/components/admin/auction-program-form";
import { programInitialDate } from "@/lib/auction-programming-server";
export const metadata={title:"Novo leilão"};
export default async function Page(){const {profile}=await requireAdmin();if(profile.role==="viewer")return <p className="p-6">Seu acesso é somente leitura.</p>;const {settings}=await getAppSettings();return <AuctionProgramForm defaultIncrement={settings.bid_increment} initialDate={await programInitialDate()}/>;}
