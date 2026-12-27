"use server";
import {z} from "zod";
import {revalidatePath} from "next/cache";
import {clubAccount,clubState} from "@/lib/club-server";
export async function playClub(season:number,kind:"mission"|"claim",item:string,answer?:number){
  const {db,id}=await clubAccount();
  if(kind==="mission" && item==="quiz" && answer!==1)return "wrong";
  if(!["mission","claim"].includes(kind))return "error";
  const result=await db.rpc("club_play",{p_customer:id,p_season:season,p_action:kind,p_item:item});
  if(result.error)return "error";
  revalidatePath("/painel","layout");
  return String(result.data);
}
export async function saveCollector(input:unknown){
  const {id,db}=await clubAccount();
  const parsed=z.object({
    shareIdentity:z.boolean().optional(),nickname:z.string().trim().max(24),photo:z.string().max(240000).regex(/^(?:data:image\/webp;base64,[a-zA-Z0-9+/=]+)?$/),
    frame:z.enum(["","frame-premium","frame-christmas"]),glow:z.enum(["","christmas-glow"]),
    title:z.enum(["","legendary-title"]),badge:z.enum(["","seal"])
  }).strict().parse(input);
  const {owned}=await clubState();
  const required:Record<string,string>={"frame-premium":"premium-1","frame-christmas":"free-5","christmas-glow":"premium-7","legendary-title":"premium-9",seal:"free-1"};
  if([parsed.frame,parsed.glow,parsed.title,parsed.badge].some(v=>v&&!owned.includes(required[v])))return false;
  const {error}=await db.from("club_profiles").upsert({customer_id:id,appearance:parsed},{onConflict:"customer_id",defaultToNull:false});
  if(!error)revalidatePath("/painel","layout");
  return !error;
}
export async function setClubVisibility(visible:boolean){
  const {id,db}=await clubAccount();
  const {error}=await db.from("club_profiles").upsert({customer_id:id,visible:z.boolean().parse(visible)},{onConflict:"customer_id",defaultToNull:false});
  if(error)throw new Error("Falha ao salvar");
  revalidatePath("/painel","layout");
}
export async function friendAction(target:string,action:string){
  const {id,db}=await clubAccount();
  const {error}=await db.rpc("club_friend",{p_customer:id,p_target:z.uuid().parse(target),p_action:action});
  revalidatePath("/painel","layout");
  return !error;
}
export async function setFriendInvites(enabled:boolean){
  const {db,id}=await clubAccount();
  const {error}=await db.from("club_profiles").update({receive_invites:z.boolean().parse(enabled)})
    .eq("customer_id",id).select("handle").single();
  if(error)throw new Error("Não foi possível salvar a preferência.");
  revalidatePath("/painel","layout");
}

export async function findPrivateFriend(code:string){
  const {db,id}=await clubAccount();
  const parsed=z.union([z.string().regex(/^[a-f0-9]{8}$/i),z.uuid()]).parse(code);
  const {data,error}=await db.rpc("club_find_friend",{p_customer:id,p_code:parsed});
  if(error)throw new Error("Busca indisponível");
  return data as string|null;
}
