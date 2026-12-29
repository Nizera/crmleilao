import "server-only";
import {cache} from "react";
import {requireCustomer} from "./dal";
import {getEnvelopeAccess,canUseEnvelopeSimulation} from "./envelope-access-server";
import {createAdminClient} from "./supabase/admin";
import {buildAlbum,type Opening,type Edition} from "./envelope-album";

export const myAlbums = cache(async () => {
  const {customer}=await requireCustomer();
  if (!(await getEnvelopeAccess(customer.id)).allowed) return [];
  const db=createAdminClient();
  const [pilot,catalog,history]=await Promise.all([
    canUseEnvelopeSimulation(customer.id),
    db.from("envelope_catalog").select("id,name,image,players,chances,active,pilot_only").order("id"),
    albumOpenings(customer.id)
  ]);
  if (catalog.error) throw catalog.error;
  return (catalog.data as (Edition & {active:boolean;pilot_only:boolean})[])
    .filter(e=>e.id!=="ano-novo"&&(pilot||!e.pilot_only)&&(e.active||history.some(h=>h.edition===e.id)))
    .map(e=>({...buildAlbum(e,history),active:e.active}));
});

// Only original paid pack openings count. Physical swaps never add or remove discoveries.
export async function albumOpenings(customerId:string, editions?:string[]) {
  const db=createAdminClient();
  const history:Opening[]=[];
  for (let offset=0;;offset+=500) {
    const query=db.from("envelope_units")
      .select("id,opened_at,player,rarity,order:envelope_orders!inner(catalog_id),issue:logistics_pending(cancelled_at)")
      .eq("customer_id",customerId).eq("order.customer_id",customerId).eq("order.kind","pack").eq("order.status","paid")
      .not("order.paid_at","is",null).gt("order.amount_cents",0).eq("order.refunded_cents",0)
      .is("order.admin_grant_batch",null).is("order.grant_logistics_id",null).not("opened_at","is",null);
    if(editions?.length)query.in("order.catalog_id",editions);
    const {data,error}=await query.order("opened_at").order("id").range(offset,offset+499);
    if(error) throw error;
    type Issue={cancelled_at:string|null};
    for(const unit of data as unknown as {id:string;opened_at:string;player:string;rarity:string;order:{catalog_id:string};issue:Issue|null}[]){
      if(unit.order.catalog_id && !unit.issue?.cancelled_at){
        history.push({id:unit.id,openedAt:unit.opened_at,edition:unit.order.catalog_id,player:unit.player,rarity:unit.rarity});
      }
    }
    if(data.length<500)break;
  }
  return history;
}

// Participation is based on settled purchases, including unopened packs.
export const participationMedal = cache(async (customerId:string) => {
  const {data,error}=await createAdminClient().from("envelope_orders").select("id")
    .eq("customer_id",customerId).eq("catalog_id","ano-novo").eq("kind","pack").eq("status","paid")
    .not("paid_at","is",null).gt("amount_cents",0).eq("refunded_cents",0)
    .is("admin_grant_batch",null).is("grant_logistics_id",null).limit(1);
  if(error) throw error;
  return data?.length ? {id:"ano-novo",name:"Virada 2027",complete:true as const} : null;
});

export const myParticipation = cache(async () => {
  const {customer}=await requireCustomer();
  return participationMedal(customer.id);
});
