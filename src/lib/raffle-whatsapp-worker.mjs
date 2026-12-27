// Run only inside the trusted CRM backend. The adapter sends one private text
// and must not log its arguments or submit them to a conversational model.
import { challengeCode, reservationText, siteUrl, whatsappEnabled } from "./raffle-express.mjs";

export function raffleReply(text) {
  if(!whatsappEnabled() || typeof text!=="string") return null;
  const message=text.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[?!.]+$/,"");
  if(/^(minhas cotas|meus numeros|quais (sao )?(os )?meus numeros|minhas rifas|pix da rifa|rifas pendentes)$/.test(message))
    return "Consulte seus números e reservas com Pix pendente. Confirme seu WhatsApp na página segura: "+siteUrl("/rifas/minhas-cotas");
  if(/^(rifas|ver rifas|rifas disponiveis)$/.test(message))
    return "Escolha sua rifa e reserve suas cotas em "+siteUrl("/rifas");
  return null;
}

export function notification(kind,order,now=Date.now()){
  const pending=["creating","pending"].includes(order.status);
  if(kind==="paid" && order.status==="paid")
    return "Pagamento confirmado • "+order.code+" • "+order.campaign.title+"\nConfira suas cotas em "+siteUrl("/rifas/minhas-cotas");
  if(kind==="winner" && order.status==="paid")
    return "Você ganhou um prêmio em "+order.campaign.title+"! Confira com a equipe dos Caras das Legends. Nunca compartilhe seus códigos.";
  if(!pending || !(Date.parse(order.reservation_expires_at)>now+30000)) return null;
  if(kind==="reminder") return "Seu Pix ainda está pendente. Se já pagou, aguarde a confirmação.\n"+reservationText(order.campaign.title,order);
  return kind==="reservation"?reservationText(order.campaign.title,order):null;
}

async function delivery(db,job,send){
  const {data:order,error}=await db.from("raffle_orders")
    .select("id,customer_id,status,amount,code,numbers,reservation_expires_at,campaign:raffle_campaigns(title),customer:customers(phone_e164),contact:raffle_express(phone,notify)")
    .eq("id",job.order_id).single();
  if(error) throw Error("order unavailable");
  const contact=Array.isArray(order.contact)?order.contact[0]:order.contact;
  if(!contact?.notify || contact.phone!==order.customer?.phone_e164) return "skipped";
  const blocked=await db.from("customer_access_state").select("blocked_at").eq("customer_id",order.customer_id).maybeSingle();
  if(blocked.error) throw Error("access unavailable");
  if(blocked.data?.blocked_at) return "skipped";
  if(job.kind==="winner"){
    const award=await db.from("raffle_awards").select("id,logistics:logistics_pending!inner(cancelled_at)")
      .eq("id",job.award_id).eq("order_id",order.id).eq("customer_id",order.customer_id)
      .is("logistics.cancelled_at",null).maybeSingle();
    if(award.error) throw Error("award unavailable");
    if(!award.data) return "skipped";
  }
  if(job.kind==="reservation" && Date.parse(order.reservation_expires_at)-Date.now()<=180000) return "skipped";
  const text=notification(job.kind,order);
  if(!text) return "skipped";
  await send({phone:contact.phone,text,event:job.event});
  return "sent";
}

// At most one attempt per event. Reconcile uncertain deliveries with the
// provider manually. Never resend a financial message on an ambiguous timeout.
export async function processRaffleMessages(db,send){
  const counts={codes:0,sent:0,skipped:0,uncertain:0};
  if(!whatsappEnabled()) return counts;
  if(typeof send!=="function") throw Error("Missing private messaging adapter");
  siteUrl("/rifas");
  const challenges=await db.from("raffle_challenges").select("id,phone").is("claimed_at",null)
    .is("used_at",null).gt("expires_at",new Date().toISOString()).order("expires_at").limit(10);
  if(challenges.error) throw Error("Queue unavailable");
  for(const row of challenges.data){
    const now=new Date().toISOString();
    const claim=await db.from("raffle_challenges").update({claimed_at:now}).eq("id",row.id)
      .is("claimed_at",null).is("used_at",null).gt("expires_at",now).select("id").maybeSingle();
    if(claim.error) throw Error("Claim failed");
    if(!claim.data) continue;
    try{
      await send({phone:row.phone,event:"otp:"+row.id,text:"Os Caras das Legends • Código para rifas: "+
        challengeCode(row.id,row.phone)+". Válido por 5 minutos a partir do pedido. Digite somente no site. Não compartilhe."});
      counts.codes++;
    }catch{counts.uncertain++;}
  }
  const {data,error}=await db.rpc("raffle_dispatch");
  if(error) throw Error("Queue unavailable");
  for(const job of data){
    let result;
    try{result=await delivery(db,job,send);}catch{result="uncertain";}
    counts[result]++;
    const saved=await db.from("raffle_messages").update({result}).eq("event",job.event);
    if(saved.error) throw Error("Could not record delivery status");
  }
  return counts;
}
