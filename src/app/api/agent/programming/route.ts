import { z } from "zod";
import { agentAuthorized } from "@/lib/agent-auction";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanupProgramImages,programScope,readBytes,saveProgram,uploadProgramImage } from "@/lib/auction-programming-server";
import { programSchema } from "@/lib/auction-programming";
import { lotImageUrl } from "@/lib/lots";

const operators=new Set(["5511999990001","5511999990002","5511999990003"]);
const deny=()=>Response.json({error:"Não autorizado."},{status:401});
function authorized(request:Request){return agentAuthorized(request.headers.get("authorization"),process.env.CRM_AGENT_SECRET);}
export async function GET(request:Request){
 if(!authorized(request))return deny();const db=createAdminClient();const scope=programScope();
 if(new URL(request.url).searchParams.get("heartbeat")==="1")await db.from("auction_agent_heartbeat").upsert({instance:scope.instance,group_jid:scope.groupJid,last_seen:new Date().toISOString(),paused:request.headers.get("x-agent-paused")==="true"});
 const {data,error}=await db.from("auction_program_commands").select("id,kind,manifest,auction_programs!inner(instance,group_jid)")
  .eq("status","pending").eq("auction_programs.instance",scope.instance).eq("auction_programs.group_jid",scope.groupJid).order("created_at").limit(1);
 if(error)return Response.json({error:"Fila indisponível."},{status:503});
 const row=data[0];if(!row)return Response.json({command:null},{headers:{"Cache-Control":"no-store"}});
 const manifest=row.manifest;
 if(Array.isArray(manifest.lots))manifest.lots=manifest.lots.map((l:Record<string,unknown>)=>{const paths=Array.isArray(l.imagePaths)&&l.imagePaths.length?l.imagePaths.map(String):[String(l.imagePath)];return {...l,imagePaths:paths,imagePath:paths[0],imageUrl:lotImageUrl(paths[0]),imageUrls:paths.map(path=>lotImageUrl(path))};});
 return Response.json({command:{id:row.id,kind:row.kind,manifest}},{headers:{"Cache-Control":"no-store"}});
}
export async function POST(request:Request){
 if(!authorized(request))return deny();const db=createAdminClient();const scope=programScope();
 let body:Record<string,unknown>;try{body=JSON.parse((await readBytes(request,4_100_000)).toString("utf8"));}catch{return Response.json({error:"Pedido inválido."},{status:400});}
 try{
  if(body.op==="cleanup")return Response.json(await cleanupProgramImages());
  if(body.op==="ack"){
   const input=z.object({op:z.literal("ack"),commandId:z.uuid(),worker:z.string().min(1).max(100),error:z.string().max(200).nullable().optional()}).strict().parse(body);
   const c=await db.from("auction_program_commands").select("id,auction_programs!inner(instance,group_jid)").eq("id",input.commandId)
    .eq("auction_programs.instance",scope.instance).eq("auction_programs.group_jid",scope.groupJid).maybeSingle();
   if(!c.data)throw new Error("Comando fora do grupo autorizado.");
   const result=await db.rpc("ack_auction_program",{p_command:input.commandId,p_worker:input.worker,p_error:input.error??null});if(result.error)throw new Error("Não foi possível confirmar o comando.");
   return Response.json({ok:true});
  }
  if(typeof body.operator!=="string"||!operators.has(body.operator))return Response.json({error:"Operador sem autorização."},{status:403});
  if(body.op==="cancel"){
   const id=z.uuid().parse(body.programId);
   const p=await db.from("auction_programs").select("revision,instance,group_jid,status").eq("id",id).maybeSingle();
   if(p.error)throw new Error("Não foi possível conferir o cancelamento.");
   if(!p.data)return Response.json({ok:true});
   if(p.data.instance!==scope.instance||p.data.group_jid!==scope.groupJid)throw new Error("Programação fora do grupo.");
   if(["cancelling","cancelled"].includes(p.data.status))return Response.json({ok:true});
   const result=await db.rpc("cancel_auction_program",{p_id:id,p_revision:p.data.revision,p_actor:body.operator});if(result.error)throw new Error(result.error.message);
   return Response.json({ok:true});
  }
  if(body.op==="image"){
   const input=z.object({op:z.literal("image"),operator:z.string(),programId:z.uuid(),base64:z.string().max(4_000_000)}).strict().parse(body);
   return Response.json({path:await uploadProgramImage(input.programId,Buffer.from(input.base64,"base64"))});
  }
  const p=programSchema.parse(body.program);
  const external=z.string().regex(/^[a-f0-9]{16}$/).parse(body.externalId);
  const existing=await db.from("auction_programs").select("id,revision,status,created_by,external_id").eq("instance",scope.instance).eq("group_jid",scope.groupJid).eq("external_id",external).maybeSingle();
  if(existing.error)throw new Error("Não foi possível conferir a programação.");
  if(existing.data&&(existing.data.created_by!==body.operator||existing.data.id!==p.id))throw new Error("Programação pertence a outro operador.");
  if(existing.data&&(body.op==="draft"||existing.data.status!=="draft"))return Response.json(existing.data);
  if(!["draft","publish"].includes(String(body.op)))throw new Error("Operação inválida.");
  return Response.json(await saveProgram({...p,publish:body.op==="publish"},body.operator,"whatsapp",external));
 }catch(e){return Response.json({error:e instanceof z.ZodError?e.issues[0]?.message:e instanceof Error?e.message:"Operação indisponível."},{status:400});}
}
