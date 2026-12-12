import { agentAuthorized } from "@/lib/agent-auction";
import { serviceRequestSchema } from "@/lib/agent-service";
import { runService } from "@/lib/agent-service-server";
import { readBytes } from "@/lib/auction-programming-server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
export async function POST(request:Request){
 if(!agentAuthorized(request.headers.get('authorization'),process.env.CRM_AGENT_SECRET))return Response.json({error:'Não autorizado.'},{status:401});
 if(process.env.CRM_AGENT_SERVICE_ENABLED!=='yes')return Response.json({error:'Atendimento em atualização.'},{status:503});
 let input:unknown;try{input=JSON.parse((await readBytes(request,4_100_000)).toString('utf8'));}catch{return Response.json({error:'Pedido inválido.'},{status:400});}
 const parsed=serviceRequestSchema.safeParse(input);if(!parsed.success)return Response.json({error:'Confira os dados e o período da solicitação.'},{status:400});
 if(parsed.data.instance!==process.env.CRM_AGENT_INSTANCE)return Response.json({error:'Instância não autorizada.'},{status:403});
 try{const result=await runService(parsed.data);if('executed'in result&&result.executed){for(const p of ['/admin/lotes','/admin/clientes','/admin/rifa','/admin/dashboard'])revalidatePath(p);revalidatePath('/painel','layout');}
  return Response.json(result,{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  const fields:Record<string,string>={title:'título',description:'descrição',email:'e-mail',amountCents:'valor do arremate',auctionDate:'data do leilão',totalNumbers:'quantidade de cotas',unitCents:'valor da cota',drawRules:'regras do sorteio',prizeTitle:'prêmio principal'};
  const error=e instanceof ZodError?`Confira ${fields[String(e.issues[0]?.path[0])]??'os dados informados'}. Os dados válidos da conversa foram preservados.`:e instanceof Error?e.message:'Não foi possível concluir o atendimento.';
  return Response.json({error},{status:400});
 }
}
