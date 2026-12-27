import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireCustomer } from "@/lib/dal";
import { targetChargeStatus, type MpOrder } from "@/lib/mercadopago";

export const clubEnabled = process.env.CLUB_ENABLED === "true";
export function clubDate() {
  return new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo"}).format(new Date());
}
export async function clubAccount() {
  if (!clubEnabled) throw new Error("Clube indisponível");
  const {customer}=await requireCustomer();
  return {id:customer.id,db:createAdminClient()};
}
export const clubState = cache(async () => {
  const {id,db}=await clubAccount();
  const today=clubDate();
  const [profile,season,history,membership,contract,cycles]=await Promise.all([
    db.from("club_profiles").select("*").eq("customer_id",id).maybeSingle(),
    db.from("club_seasons").select("*").eq("state","active").lte("starts_on",today).gte("ends_on",today).maybeSingle(),
    db.from("club_claims").select("reward,season,detail").eq("customer_id",id),
    db.rpc("club_member",{p_customer:id}),
    db.from("club_subscriptions").select("status,next_payment").eq("customer_id",id).neq("status","failed").order("created_at",{ascending:false}).limit(1).maybeSingle(),
    db.from("club_cycles").select("paid_at,valid_until,status,cents,club_subscriptions!inner(customer_id)").eq("club_subscriptions.customer_id",id).order("paid_at",{ascending:false}).limit(12)
  ]);
  if(membership.error||contract.error||cycles.error)throw new Error("Assinatura indisponível");
  const member=membership.data===true;
  const week=new Date(today+"T00:00:00Z");
  week.setUTCDate(week.getUTCDate()-(week.getUTCDay()+6)%7);
  const monday=week.toISOString().slice(0,10);
  if(profile.error || season.error || history.error) throw new Error("Clube indisponível");
  const s=season.data;
  const claims=history.data ?? [];
  const [tasks,order]=await Promise.all([
    db.from("club_tasks").select("mission,day,xp").eq("customer_id",id).eq("season",s?.id??0),
    db.from("club_orders").select("status").eq("customer_id",id).eq("season",s?.id??0).neq("status","failed").maybeSingle()
  ]);
  if(tasks.error || order.error) throw new Error("Progresso indisponível");
  const rows=tasks.data??[];
  return {member,history:claims,subscription:contract.data,cycles:cycles.data.map(({paid_at,valid_until,status,cents})=>({paid_at,valid_until,status,cents})),pixStatus:order.data?.status,season:s,profile:profile.data,claims:claims.filter(c=>c.season===s?.id),owned:claims.map(c=>String(c.reward)),
    xp:Math.min(1000,rows.reduce((sum,t)=>sum+t.xp,0)),premium:member||order.data?.status==="paid",
    completed:rows.filter(t=>t.mission==="weekly"?t.day===monday:t.day===today || !["checkin","quiz"].includes(t.mission)).map(t=>String(t.mission))};
});

export async function settleClub(payment:MpOrder) {
  if(!payment.externalReference?.startsWith("club_")) return;
  const db=createAdminClient();
  const id=payment.externalReference.slice(5);
  const {data,error}=await db.from("club_orders").select("id,cents,mp_id,season").eq("id",id).maybeSingle();
  if(error) throw error;
  if(!data) return;
  if(!data.mp_id) throw new Error("Pix em criação");
  if(data.mp_id!==payment.id || Math.round(payment.amount*100)!==data.cents) throw new Error("Pix divergente");
  const target=targetChargeStatus(payment.status,payment.statusDetail);
  const refund=["refunded","charged_back"].includes(payment.status)||payment.statusDetail==="refunded";
  const status=refund?"refunded":payment.statusDetail==="partially_refunded"?"review":target==="approved"?(payment.statusDetail==="accredited"?"paid":"review"):target==="cancelled"||target==="rejected"||target==="expired"?"failed":null;
  if(!status)return;
  const result=await db.from("club_orders").update({status,...(status==="paid"?{paid_at:payment.dateApproved??new Date().toISOString()}:{})})
    .eq("id",id).in("status",refund||status==="review"?["pending","paid","review"]:["pending"]);
  if(result.error) throw result.error;
}

export const clubBenefits=cache(async()=>{
  if(!clubEnabled || !(await clubState()).member)return null;
  const {data,error}=await createAdminClient().from("club_benefits").select("store_pct,packs_pct,coins_pct").eq("enabled",true).maybeSingle();
  if(error)throw error;
  return data?{store:Number(data.store_pct),packs:Number(data.packs_pct),coins:Number(data.coins_pct)}:null;
});
