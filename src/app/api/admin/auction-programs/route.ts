import { requireAdmin } from "@/lib/dal";
import { loadPrograms,readBytes,uploadProgramImage } from "@/lib/auction-programming-server";
import { rethrowIfRedirect } from "@/lib/result";
import { z } from "zod";
export async function GET(request:Request){
 await requireAdmin();const id=new URL(request.url).searchParams.get("id");
 if(id&&!z.uuid().safeParse(id).success)return Response.json({error:"Pedido inválido."},{status:400});
 try{return Response.json(await loadPrograms(id??undefined,true),{headers:{"Cache-Control":"no-store"}});}
 catch{return Response.json({error:"Não foi possível atualizar a programação."},{status:503});}
}
export async function POST(request:Request){
 const {profile}=await requireAdmin();if(profile.role==="viewer")return Response.json({error:"Somente leitura."},{status:403});
 const id=new URL(request.url).searchParams.get("id");if(!z.uuid().safeParse(id).success)return Response.json({error:"Pedido inválido."},{status:400});
 try{return Response.json({path:await uploadProgramImage(id!,await readBytes(request))});}
 catch(e){rethrowIfRedirect(e);return Response.json({error:e instanceof Error?e.message:"Falha no upload."},{status:400});}
}
