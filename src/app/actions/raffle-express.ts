"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireAdmin } from "@/lib/dal";
import { allow, allowPublic, clientIp } from "@/lib/ratelimit";
import { createAdminClient } from "@/lib/supabase/admin";
import { brazilianCustomerPhoneCandidates, customerSearchFilters } from "@/lib/phone";
import { ensureRafflePix, syncRafflePayment } from "@/lib/raffles-server";
import { raffleReservationExpired } from "@/lib/raffle-reservation";
import { challengeCode, expressEnabled, matches, paymentPath, readTicket, reservationText,
  siteUrl, subjectKey, ticket, whatsappEnabled } from "@/lib/raffle-express.mjs";
import type { RaffleOrder } from "@/lib/raffles";

const unavailable = "Não foi possível concluir. Tente novamente ou fale com a equipe.";
const identityError = "Confira os dados da compra. Se precisar, peça à equipe para conferir seu cadastro.";
const invalidCode = "Código inválido ou vencido. Confira o WhatsApp ou peça outro código.";
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const phone = z.string().max(25).regex(/^[+\d ()-]+$/).transform(v=>brazilianCustomerPhoneCandidates(v))
  .refine(v=>/^\+55[1-9]\d{9,10}$/.test(v[0]??""));
const quote = z.object({
  campaign:z.uuid(), key:z.uuid(), numbers:z.array(z.int().min(0).max(9999)).min(1).max(1000).optional(),
  quantity:z.int().min(1).max(1000).optional(), unit:z.number().positive().max(10000),
  total:z.number().positive().max(10000000), notify:z.boolean(),
}).refine(v=>Boolean(v.numbers)!==Boolean(v.quantity));
const contact = z.object({name:z.string().trim().min(2).max(120),phone,email});
type Result<T> = {ok:true;data:T}|{ok:false;error:string};
const fail = (error=unavailable)=>({ok:false as const,error});
const ok = <T,>(data:T)=>({ok:true as const,data});

async function staff(){
  const {profile}=await requireAdmin();
  if (!expressEnabled() || !["owner","staff"].includes(profile.role) ||
    !await allow("store-catalog-write",profile.id)) return null;
  return profile.id;
}
export async function searchRaffleCustomers(query:string):Promise<Result<{
  id:string;name:string|null;phone_e164:string;email:string|null
}[]>>{
  if (!await staff() || typeof query!=="string") return fail();
  const term=query.trim().slice(0,64);
  const filters=/^\d{4}$/.test(term)?["phone_e164.like.%"+term]:customerSearchFilters(term);
  if (!filters.length) return fail("Informe um nome ou os quatro últimos dígitos.");
  const {data,error}=await createAdminClient().from("customers").select("id,name,phone_e164,email")
    .or(filters.join(",")).order("name").limit(15);
  return error?fail():ok(data);
}

export async function requestRaffleCode(raw:string):Promise<Result<string>>{
  const parsed=phone.safeParse(raw);
  if(!parsed.success) return fail("Informe o WhatsApp com DDD.");
  if(!whatsappEnabled()) return fail();
  const number=parsed.data[0];
  const key=subjectKey([...parsed.data].sort()[0]);
  if(!await allowPublic("customer-email-send","raffle:"+key) ||
     !await allow("customer-email-send","raffle-global:"+key) ||
     !await allow("store-checkout","raffle-ip:"+await clientIp()))
    return fail("Muitos pedidos. Aguarde antes de solicitar outro código.");
  const id=randomUUID();
  const {error}=await createAdminClient().from("raffle_challenges").upsert({
    id,phone:number,expires_at:new Date(Date.now()+300000).toISOString(),used_at:null,claimed_at:null
  },{onConflict:"phone"});
  return error?fail():ok(id);
}

export async function verifyRaffleCode(id:string,code:string):Promise<Result<string>>{
  if(!whatsappEnabled() || !z.uuid().safeParse(id).success || typeof code!=="string" ||
     !/^\d{6}$/.test(code) || !await allowPublic("customer-email-verify","raffle:"+id) ||
     !await allow("customer-email-verify","raffle-global:"+id)) return fail(invalidCode);
  const db=createAdminClient(), now=new Date().toISOString();
  const {data}=await db.from("raffle_challenges").select("phone").eq("id",id)
    .is("used_at",null).gt("expires_at",now).maybeSingle();
  if(!data || !matches(code,challengeCode(id,data.phone))) return fail(invalidCode);
  const {data:expires}=await db.rpc("consume_raffle_challenge",{p_id:id,p_phone:data.phone});
  return expires?ok(ticket("guest",id,Number(expires))):fail(invalidCode);
}

async function verifiedPhones(proof:string){
  const id=whatsappEnabled() && readTicket("guest",proof);
  if(!id || !await allow("store-checkout","guest:"+id)) return null;
  const {data}=await createAdminClient().from("raffle_challenges").select("phone").eq("id",id)
    .not("used_at","is",null).gt("expires_at",new Date().toISOString()).maybeSingle();
  return data?brazilianCustomerPhoneCandidates(data.phone):null;
}

type Buyer={actor:string|null;selected:string|null;phones:string[];name:string;email:string};
async function reserve(raw:unknown,buyer:Buyer):Promise<Result<{path:string;message:string}>>{
  const parsed=quote.safeParse(raw);
  if(!parsed.success) return fail("Confira a quantidade e o total.");
  const p=parsed.data, db=createAdminClient();
  if(!await allow("store-checkout","raffle:"+subjectKey([...buyer.phones].sort()[0]))) return fail("Aguarde para reservar novamente.");
  if(buyer.actor || p.notify) { try{siteUrl("/rifas");}catch{return fail("Configure o endereço do site.");} }
  const {data:id,error}=await db.rpc("reserve_raffle_express",{
    p_campaign:p.campaign,p_key:p.key,p_numbers:p.numbers??null,p_quantity:p.quantity??null,
    p_unit:p.unit,p_total:p.total,p_actor:buyer.actor,p_selected:buyer.selected,p_name:buyer.name,
    p_phones:buyer.phones,p_email:buyer.email,p_notify:p.notify && whatsappEnabled()
  });
  if(error){
    if(error.code==="23505" || error.message==="IDENTITY_CONFLICT") return fail(identityError);
    return fail(error.code==="P0001"?error.message:unavailable);
  }
  const {data:order}=await db.from("raffle_orders").select("*,campaign:raffle_campaigns(title)")
    .eq("id",id).eq("request_key",p.key).single();
  if(!order) return fail("Confira Minhas cotas antes de tentar novamente.");
  if(!raffleReservationExpired(order)){
    try{await ensureRafflePix(order,AbortSignal.timeout(6000));}catch{/* a reconciliação retoma o Pix */}
  }
  return ok({path:paymentPath(order),message:buyer.actor?reservationText(order.campaign.title,order):""});
}

export async function reserveAssisted(raw:unknown,details:unknown){
  const actor=await staff();
  const form=z.object({selected:z.uuid().nullable(),name:z.string().trim().max(120),phone,email:z.union([email,z.literal("")])}).safeParse(details);
  if(!actor || !form.success) return fail("Confira o telefone e o e-mail.");
  const d=form.data;
  if(!d.selected && (!d.email || d.name.length<2)) return fail("Informe o nome e o e-mail.");
  return reserve(raw,{actor,selected:d.selected,name:d.name,phones:d.phone,email:d.email});
}
export async function reserveGuest(raw:unknown,details:unknown,proof:string){
  const phones=await verifiedPhones(proof);
  const form=contact.safeParse(details);
  if(!phones || !form.success || phones[0]!==form.data.phone[0]) return fail("Confira nome, e-mail e confirmação do WhatsApp.");
  return reserve(raw,{actor:null,selected:null,name:form.data.name,phones,email:form.data.email});
}

export type GuestRow={code:string;title:string;amount:number;status:string;numbers:number[];path:string|null};
export async function guestOrders(proof:string,address:string,page=0):Promise<Result<GuestRow[]>>{
  const phones=await verifiedPhones(proof), parsed=email.safeParse(address);
  if(!phones || !parsed.success || !Number.isSafeInteger(page) || page<0 || page>10000) return fail(identityError);
  const {data,error}=await createAdminClient().rpc("raffle_guest_orders",{p_phones:phones,p_email:parsed.data,p_page:page});
  if(error) return fail(error.message==="IDENTITY_CONFLICT"?identityError:unavailable);
  return ok((data as (RaffleOrder & {title:string})[]).map(o=>({code:o.code,title:o.title,
    amount:o.amount,status:o.status,numbers:o.numbers,
    path:["creating","pending"].includes(o.status)&&!raffleReservationExpired(o)?paymentPath(o):null})));
}

export type PublicPayment={title:string;amount:number;status:string;code:string;numbers:number[];
  deadline:string;qr:string|null;image:string|null};
export async function readRafflePayment(token:string):Promise<Result<PublicPayment>>{
  const id=readTicket("order",token);
  if(!id) return fail("Link inválido ou vencido. Consulte Minhas cotas.");
  const db=createAdminClient();
  const read=()=>db.from("raffle_orders").select("*,campaign:raffle_campaigns(title)").eq("id",id).single();
  let {data:o}=await read();
  if(!o) return fail();
  if(["creating","pending"].includes(o.status) && !raffleReservationExpired(o) &&
    await allow("store-sync","express:"+id)){
    try{
      const signal=AbortSignal.timeout(5000);
      if(o.mp_order_id) await syncRafflePayment(o as RaffleOrder,signal);
      else await ensureRafflePix(o as RaffleOrder,signal);
      o=(await read()).data;
    }catch{/* o webhook e a reconciliação continuam ativos */}
  }
  if(!o) return fail();
  const live=["creating","pending"].includes(o.status) && !raffleReservationExpired(o);
  return ok({title:o.campaign.title,amount:o.amount,status:o.status,code:o.code,numbers:o.numbers,
    deadline:o.reservation_expires_at,qr:live?o.qr_code:null,image:live?o.qr_code_base64:null});
}

export async function assistedPaymentMessage(id:string):Promise<Result<string>>{
  if(!await staff() || !z.uuid().safeParse(id).success) return fail();
  const {data}=await createAdminClient().from("raffle_orders")
    .select("id,code,status,numbers,amount,created_at,reservation_expires_at,campaign:raffle_campaigns(title)")
    .eq("id",id).in("status",["creating","pending"]).maybeSingle();
  if(!data || raffleReservationExpired(data)) return fail("Esta reserva não está mais disponível para pagamento.");
  try{return ok(reservationText((data.campaign as unknown as {title:string}).title,data));}
  catch{return fail("Confira o endereço configurado para o site.");}
}
