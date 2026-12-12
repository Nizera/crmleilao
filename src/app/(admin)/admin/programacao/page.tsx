import { requireAdmin } from "@/lib/dal";
import { loadPrograms } from "@/lib/auction-programming-server";
import { AuctionProgramLive } from "@/components/admin/auction-program-live";
export const metadata={title:"Programação do leilão"};
export default async function Page(){const {profile}=await requireAdmin();let snapshot;try{snapshot=await loadPrograms();}catch{return <main className="p-6"><h1 className="text-2xl font-semibold">Programação</h1><p role="alert" className="mt-4">A estrutura da programação ainda não está disponível. Ative a migração preparada e confira a configuração do agente.</p></main>;}return <AuctionProgramLive initial={snapshot} canEdit={profile.role!=="viewer"}/>;}
