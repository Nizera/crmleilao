import "server-only";
import {getOrder,targetChargeStatus} from "@/lib/mercadopago";
import {createAdminClient} from "@/lib/supabase/admin";
import {cancelCharge,getChargeById,recoverChargeOrder,syncChargeWithMp} from "@/lib/charges-server";

/** Teto para uma etapa sem sinal próprio não segurar a função além do orçamento. */
function withBudget<T>(promise:Promise<T>,ms:number):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 const limit=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Etapa excedeu o orçamento do cron.")),Math.max(250,ms));});
 return Promise.race([promise,limit]).finally(()=>clearTimeout(timer));
}

/** Nunca cancela lotes antes de encerrar o Pix real; lotes mais novos continuam elegíveis. */
export async function reconcileAuctionDeadlines(budgetMs=40000){
 const db=createAdminClient();const started=Date.now();let cancelled=0,failed=0,checked=0,recoveryChecked=0;
 // Toda chamada ao Supabase recebe o orçamento restante: com a camada HTTP
 // travada, a rotina aborta e responde 503 controlado em vez de estourar
 // os 60s da função a cada minuto.
 const remaining=(cap=budgetMs)=>Math.max(250,Math.min(cap,budgetMs-(Date.now()-started)-250));
 const signal=(cap?:number)=>AbortSignal.timeout(remaining(cap));
 const recovery=await db.from('charges').select('id').in('status',['pending','in_process']).not('pix_issue_since','is',null).lt('pix_attempts',4).or(`pix_last_attempt_at.is.null,pix_last_attempt_at.lte.${new Date(Date.now()-300000).toISOString()}`).order('pix_last_attempt_at',{ascending:true,nullsFirst:true}).limit(2).abortSignal(signal());
 if(recovery.error)throw new Error('Fila de recuperação do Pix indisponível.');
 for(const charge of recovery.data??[]){if(Date.now()-started>budgetMs-12000)break;recoveryChecked++;try{await withBudget(syncChargeWithMp(charge.id,true),remaining(12000));}catch{failed++;}}
 // Formaliza as quarentenas de 48h vencidas (estado + histórico). A leitura
 // já ignora vencida pelo relógio; isto só fecha o registro. Sem a migração
 // (PGRST202), segue sem formalizar em vez de derrubar a expiração de lotes.
 const quarentenas=await db.rpc("catalogo_expirar_quarentenas").abortSignal(signal());
 if(quarentenas.error&&quarentenas.error.code!=="PGRST202")throw new Error("Expiração de quarentenas indisponível.");
 const quarantinesExpired=quarentenas.error?0:Number(quarentenas.data??0);
 const notice=await db.rpc("notify_auction_payment_deadlines").abortSignal(signal());if(notice.error)throw new Error("Avisos de pagamento indisponíveis.");
 const handled=new Set<string>();
 while(Date.now()-started<budgetMs-1500){
  const {data,error}=await db.rpc("claim_auction_payment_expirations",{p_limit:3}).abortSignal(signal());if(error)throw new Error("Fila de expiração indisponível.");if(!data?.length)break;
  for(const lot of data){
   if(Date.now()-started>budgetMs-1000)break;
   checked++;
   try{
    if(lot.charge_id&&!handled.has(lot.charge_id)){
     let charge=await withBudget(getChargeById(lot.charge_id),remaining(12000));
     const chargeSignal=signal(12000);
     if(charge&&!charge.mp_payment_id&&(charge.status==='pending'||charge.status==='in_process')){await recoverChargeOrder(charge.id,chargeSignal);charge=await withBudget(getChargeById(charge.id),remaining(12000));}
     if(!charge)throw new Error("Cobrança indisponível.");
     if(charge.status==='pending'||charge.status==='in_process'){
      const result=await cancelCharge(charge.id,chargeSignal);
      if(!result.ok&&result.reason!=='already_approved')throw new Error("Encerramento do Pix não confirmado.");
     }else if(charge.status==='approved'){
      // Não cancela nem desvincula um pagamento confirmado.
      failed++;continue;
     }else{
      // A rotina normal de sincronização é quem libera vínculos terminais.
      const remote=charge.mp_payment_id?await getOrder(charge.mp_payment_id,chargeSignal):null;
      const target=remote?targetChargeStatus(remote.status,remote.statusDetail):null;
      if(!remote||!target||target==='approved')throw new Error("Não foi possível confirmar o encerramento.");
      const released=await db.rpc('release_closed_auction_charge',{p_charge:charge.id,p_remote_id:remote.id,p_reference:remote.externalReference,p_amount:remote.amount,p_status:target}).abortSignal(signal());
      if(released.error||!released.data)throw new Error("Não foi possível liberar o vínculo encerrado.");
     }
     handled.add(lot.charge_id);
    }
    const result=await db.rpc("expire_unpaid_auction_lot",{p_lot:lot.id}).abortSignal(signal());if(result.error)throw result.error;
    if(result.data)cancelled++;
   }catch{failed++;}
  }
 }
 return {checked,cancelled,failed,recoveryChecked,quarantinesExpired,notifications:Number(notice.data??0)};
}
