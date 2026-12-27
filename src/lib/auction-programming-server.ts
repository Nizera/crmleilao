import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { programSchema,programImagesReady,programShowsOnDashboard,pauseStateOf,normalizeProgramLotImages,missingPhotoMessage,canReopenProgramAsDraft, type AuctionProgram, type LiveAuctionProgram, type ProgramInput } from "./auction-programming";

export function programScope() {
 const instance=process.env.CRM_AGENT_INSTANCE,groupJid=process.env.CRM_AGENT_GROUP_JID;
 if(!instance||!groupJid)throw new Error("Configure a instância e o grupo do agente antes de programar.");
 return {instance,groupJid};
}
export async function programInitialDate(){return new Date(Date.now()+10*60000).toISOString();}
export async function saveProgram(input:ProgramInput,actor:string,source:"crm"|"whatsapp"="crm",externalId?:string) {
 const parsed=programSchema.parse(input);
 const p={...parsed,lots:parsed.lots.map(l=>normalizeProgramLotImages(l))};
 if(p.publish){
  const missing=missingPhotoMessage(p.lots);if(missing)throw new Error(missing);
  if(!p.lots.length)throw new Error("Inclua ao menos um lote antes de publicar.");
  if(Date.parse(p.startsAt)<=Date.now())throw new Error("Escolha um horário futuro para publicar.");
 }
 const {data,error}=await createAdminClient().rpc("save_auction_program",{
  p_id:p.id,p_revision:p.revision,p_header:{title:p.title,startsAt:p.startsAt,modality:p.modality,endsAt:p.endsAt,...programScope(),source,externalId},
  p_lots:p.lots,p_publish:p.publish,p_actor:actor,
 });
 if(error){if(error.code==="23505")throw new Error("Já existe uma programação publicada neste grupo. Aguarde ou cancele antes de agendar outra.");throw new Error(error.message);}
 return data as {id:string;revision:number;status:string};
}
export async function loadPrograms(id?:string,live=false) {
 const db=createAdminClient();
 const lotFields=!id?"id,position,title,leader_cents,execution_status,sync_status,updated_at":live?
  "id,position,title,image_path,image_paths,final_image_path,start_cents,increment_cents,buy_now_cents,option_cents,execution_status,opened_at,cutoff,closed_at,close_reason,leader_cents,crm_lot_id,sync_status,updated_at,poll_issues,leader_label":"*";
 let query=db.from("auction_programs").select(`*,auction_program_lots(${lotFields})`).order("created_at",{ascending:false}).limit(20);
 if(id)query=query.eq("id",id);
 const [programs,heartbeat]=await Promise.all([query,db.from("auction_agent_heartbeat").select("last_seen,paused").eq("instance",programScope().instance).maybeSingle()]);
 if(programs.error)throw new Error("Não foi possível carregar a programação. Confira a ativação da estrutura do banco.");
 const rows=programs.data as unknown as AuctionProgram[];
 for(const p of rows)p.auction_program_lots.sort((a,b)=>a.position-b.position);
 for(const p of rows)for(const l of p.auction_program_lots)l.display_image_path=l.final_image_path??l.image_path;
 return {programs:rows,heartbeat:heartbeat.data??null,serverTime:new Date().toISOString()};
}
// Programa do agente rolando agora (em andamento ou pausado), para o
// dashboard. Sem leilão ao vivo — ou sem a estrutura configurada —
// retorna null e o dashboard simplesmente não mostra o cartão.
export async function loadLiveProgram():Promise<LiveAuctionProgram|null> {
 try{
  const scope=programScope();
  const {data,error}=await createAdminClient().from("auction_programs")
   .select("id,title,status,starts_at,modality,revision,pause_state")
   .eq("instance",scope.instance).eq("group_jid",scope.groupJid)
   .in("status",["pending","scheduled","running"])
   .order("created_at",{ascending:false}).limit(5);
  if(error||!data)return null;
  const live=data.find(p=>programShowsOnDashboard(p));
  return live?{...live,pause_state:pauseStateOf(live)}:null;
 }catch{return null;}
}
export async function readBytes(request:Request,limit=3_000_000) {
 const chunks:Uint8Array[]=[];let size=0;const reader=request.body?.getReader();if(!reader)throw new Error("Imagem ausente.");
 try{while(true){const v=await reader.read();if(v.done)break;size+=v.value.length;if(size>limit){await reader.cancel();throw new Error("Imagem acima de 3 MB.");}chunks.push(v.value);}}finally{reader.releaseLock();}
 return Buffer.concat(chunks);
}
export async function uploadProgramImage(programId:string,bytes:Buffer) {
 const db=createAdminClient();const scope=programScope();
 const p=await db.from("auction_programs").select("status,instance,group_jid").eq("id",programId).maybeSingle();
 if(p.error||!p.data||p.data.instance!==scope.instance||p.data.group_jid!==scope.groupJid)throw new Error("Salve o rascunho antes de anexar fotos. Programações publicadas não podem ser alteradas.");
 if(p.data.status!=="draft"){
  // Cancelada antes de abrir (ou erro na publicação): pode anexar foto e
  // republicar direto, sem clonar a programação.
  const lots=await db.from("auction_program_lots").select("execution_status,leader_cents,crm_lot_id,opened_at").eq("program_id",programId);
  if(lots.error||!canReopenProgramAsDraft({status:p.data.status,auction_program_lots:lots.data}))throw new Error("Salve o rascunho antes de anexar fotos. Programações publicadas não podem ser alteradas.");
 }
 const jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(!bytes.length||bytes.length>3_000_000||(!jpeg&&!png))throw new Error("Use uma foto JPEG ou PNG de até 3 MB.");
 const path=`programming/${programId}/${createHash("sha256").update(bytes).digest("hex")}.${jpeg?"jpg":"png"}`;
 const {error}=await db.storage.from("lot-images").upload(path,bytes,{contentType:jpeg?"image/jpeg":"image/png",upsert:true});
 if(error)throw new Error("Não foi possível salvar a foto.");
 const registered=await db.from("auction_program_images").upsert({path,program_id:programId,cleaned_at:null},{onConflict:"path,program_id"});
 if(registered.error)throw new Error("Não foi possível vincular a foto ao rascunho.");
 return path;
}

// Only terminal, fully synced programs qualify. Never remove an image referenced by a customer lot.
export async function cleanupProgramImages() {
 const db=createAdminClient();const cutoff=new Date(Date.now()-15*60_000).toISOString();
 const programs=await db.from("auction_programs").select("id").in("status",["completed","cancelled"]).lt("updated_at",cutoff).limit(10);
 if(programs.error)throw new Error("Limpeza indisponível.");let removed=0;
 for(const p of programs.data){
  const lots=await db.from("auction_program_lots").select("execution_status,sync_status,leader_cents,crm_lot_id").eq("program_id",p.id);
  if(lots.error||!programImagesReady(lots.data))continue;
  const images=await db.from("auction_program_images").select("path").eq("program_id",p.id).is("cleaned_at",null).limit(100);
  if(images.error)continue;
  for(const {path}of images.data){
   if(!path.startsWith(`programming/${p.id}/`))continue;
   const refs=await db.from("lots").select("id").contains("images",[path]).limit(1);
   if(refs.error||refs.data.length)continue;
   const result=await db.storage.from("lot-images").remove([path]);if(result.error)continue;
   const cleared=await db.from("auction_program_lots").update({image_path:null,image_paths:[],image_cleaned_at:new Date().toISOString()}).eq("program_id",p.id).contains("image_paths",[path]);
   if(cleared.error)continue;
   await db.from("auction_program_images").update({cleaned_at:new Date().toISOString()}).eq("path",path).eq("program_id",p.id);
   removed++;
  }
 }
 return {removed};
}
