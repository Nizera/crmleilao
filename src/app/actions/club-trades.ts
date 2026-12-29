"use server";

import {revalidatePath} from "next/cache";
import {z} from "zod";
import {clubAccount} from "@/lib/club-server";
import {myAlbums,participationMedal} from "@/lib/envelope-album-server";

export async function displayAlbumMedal(form:FormData){
  const {id,db}=await clubAccount();
  const edition=z.string().max(80).parse(form.get("edition"));
  const earned=edition==="ano-novo"?await participationMedal(id):(await myAlbums()).find(a=>a.complete&&a.id===edition);
  if(edition&&!earned)throw new Error("Medalha indisponível.");
  const {error}=await db.from("club_profiles").upsert({customer_id:id,album_medal:earned?.name??null},{onConflict:"customer_id",defaultToNull:false});
  if(error)throw new Error("Não foi possível atualizar sua medalha.");
  revalidatePath("/painel","layout");
}
import {requireAdmin} from "@/lib/dal";
import {canUseReportFunctions} from "@/lib/report-access";
import {createAdminClient} from "@/lib/supabase/admin";

export async function changeTrade(form:FormData){
  if(process.env.SUBSCRIBER_TRADES_RELEASED!=="true"||process.env.CLUB_TRADE_ROUTES!=="true")return false;
  const {id,db}=await clubAccount();
  const action=z.enum(["publish","hide","offer","accept","cancel","decline"]).parse(form.get("action"));
  const {error}=await db.rpc("club_trade_change",{p_me:id,p_action:action,p_id:z.uuid().parse(form.get("id")),
    p_other:action==="offer"?z.uuid().parse(form.get("other")):null});
  revalidatePath("/painel","layout");
  revalidatePath("/admin/pendencias");
  return !error;
}

export async function finishTrade(form:FormData){
  if(process.env.SUBSCRIBER_TRADES_RELEASED!=="true")throw new Error("Trocas indisponíveis");
  const {user,profile}=await requireAdmin();
  if(profile.role==="viewer"||!canUseReportFunctions(user.email))throw new Error("Acesso negado");
  const {data,error}=await createAdminClient().from("club_trades")
    .update({separated_at:new Date().toISOString(),separated_by:user.id})
    .eq("id",z.uuid().parse(form.get("id"))).eq("state","accepted").is("separated_at",null).select("id").single();
  if(error||!data)throw new Error("Atualize a fila e confira a troca.");
  revalidatePath("/admin/pendencias");
  revalidatePath("/painel","layout");
}

export async function visitCollector(token:string){
  const {id,db}=await clubAccount();
  const target=z.uuid().parse(token);
  const {data}=await db.rpc("club_directory",{p_customer:id});
  if(!data?.some((r:{token:string;card:unknown})=>r.token===target&&r.card))return null;
  const {data:p}=await db.from("club_profiles").select("customer_id,appearance")
    .eq("handle",target).eq("visible",true).maybeSingle();
  if(!p)return null;
  const {albumOpenings}=await import("@/lib/envelope-album-server");
  const {buildAlbum}=await import("@/lib/envelope-album");
  const [history,catalog]=await Promise.all([albumOpenings(p.customer_id),
    db.from("envelope_catalog").select("id,name,image,players,chances").eq("pilot_only",false)]);
  if(catalog.error)throw new Error("Álbuns indisponíveis");
  const medals=(catalog.data??[]).filter(e=>e.id!=="ano-novo"&&buildAlbum(e,history).complete).map(e=>e.name as string);
  const participation=await participationMedal(p.customer_id);
  if(participation)medals.push(participation.name);
  const photo=p.appearance?.shareIdentity===true?p.appearance.photo:"";
  return {medals,photo:typeof photo==="string"&&photo.startsWith("data:image/webp;base64,")?photo:""};
}
