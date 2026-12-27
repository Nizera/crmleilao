import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin,getAppSettings } from "@/lib/dal";
import { loadPrograms } from "@/lib/auction-programming-server";
import { AuctionProgramLive } from "@/components/admin/auction-program-live";
import { AuctionProgramForm } from "@/components/admin/auction-program-form";
import { canReopenProgramAsDraft } from "@/lib/auction-programming";
export const metadata={title:"Acompanhar leilão"};
export default async function Page({params}:{params:Promise<{id:string}>}){const {profile}=await requireAdmin();const {id}=await params;if(!z.uuid().safeParse(id).success)notFound();const snapshot=await loadPrograms(id);const p=snapshot.programs[0];if(!p)notFound();if((p.status==="draft"||canReopenProgramAsDraft(p))&&profile.role!=="viewer"){const {settings}=await getAppSettings();return <AuctionProgramForm initial={p} defaultIncrement={settings.bid_increment} initialDate={p.starts_at}/>;}return <AuctionProgramLive initial={snapshot} id={id} canEdit={profile.role!=="viewer"}/>;}
