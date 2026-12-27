"use server";

import {z} from "zod";
import {clubAccount,clubEnabled,clubDate} from "@/lib/club-server";
import type {TradeData} from "@/components/client/trade-panel";

// Use only the authenticated collector's unit and already published offers.
export async function openingExtras(unitId:string, duplicate:boolean) {
  if(!clubEnabled)return null;
  const {db,id}=await clubAccount();
  const {data:unit,error}=await db.from("envelope_units")
    .select("logistics_id,opened_at,order:envelope_orders!inner(amount_cents,admin_grant_batch)")
    .eq("id",z.uuid().parse(unitId)).eq("customer_id",id).eq("order.customer_id",id)
    .eq("order.status","paid").not("opened_at","is",null).maybeSingle();
  if(error||!unit)return null;
  const trades=duplicate&&process.env.SUBSCRIBER_TRADES_RELEASED==="true"&&process.env.CLUB_TRADE_ROUTES==="true";
  const today=clubDate();
  const [profile,active,panel]=await Promise.all([
    db.from("club_profiles").select("handle").eq("customer_id",id).eq("visible",true).maybeSingle(),
    db.from("club_seasons").select("id,starts_on,config").eq("state","active")
      .lte("starts_on",today).gte("ends_on",today).maybeSingle(),
    trades?db.rpc("club_trade_panel",{p_me:id}):null
  ]);
  const data=panel?.data as TradeData|null;
  const own=data?.day?data.items.find(i=>i.item&&i.item===unit.logistics_id):undefined;
  const offers=data?.items.filter(i=>i.token&&i.listing)??[];
  const friends=new Set(offers.map(i=>i.token)).size;
  const example=offers.find(i=>i.kind==="Pacotinho")??offers[0];
  let reason:string|null=null;
  if(trades&&!own){
    if(!data)reason="Central indisponível no momento.";
    else if(!data.day)reason="Trocas de terça a domingo.";
    else if(!unit.logistics_id)reason="Este prêmio não possui envio individual para troca.";
    else {
      const {data:delivery}=await db.from("logistics_pending").select("shipping_date,shipment_id,cancelled_at")
        .eq("id",unit.logistics_id).eq("customer_id",id).maybeSingle();
      reason=delivery?.shipment_id||delivery?.cancelled_at?"O envio já foi fechado ou cancelado.":
        delivery&&delivery.shipping_date!==data.day?"Este item é de outro período de envio.":
        "Item indisponível. Confira o frete pago e a situação do envio na Central.";
    }
  }
  const order=Array.isArray(unit.order)?unit.order[0]:unit.order;
  const season=active.data;
  const tasks=season?await db.from("club_tasks").select("mission,xp").eq("customer_id",id).eq("season",season.id):null;
  const total=tasks?.data?.reduce((sum,t)=>sum+Number(t.xp),0)??0;
  const xp=Number(season?.config?.xp?.discovery);
  const eligible=season&&xp>0&&order?.amount_cents>0&&!order.admin_grant_batch&&
    unit.opened_at>=season.starts_on&&tasks?.data&&!tasks.data.some(t=>t.mission==="discovery")&&total<1000;
  return {
    handle:profile.data?.handle,
    mission:eligible?{season:Number(season.id),xp:Math.min(xp,1000-total)}:null,
    trade:!trades?null:{
      friends,item:own?.item,listed:Boolean(own?.listing),
      reason,suggestion:example?{title:example.title,kind:example.kind}:null
    }
  };
}
