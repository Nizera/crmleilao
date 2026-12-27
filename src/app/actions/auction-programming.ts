"use server";
import { revalidatePath } from "next/cache";
import { requireAdmin, searchVariedades } from "@/lib/dal";
import { rethrowIfRedirect } from "@/lib/result";
import { saveProgram } from "@/lib/auction-programming-server";
import { programSchema,programValidationMessage } from "@/lib/auction-programming";
import { createAdminClient } from "@/lib/supabase/admin";

export async function saveAuctionProgram(input:unknown) {
 try{const {profile}=await requireAdmin();if(profile.role==="viewer")return {ok:false as const,error:"Seu acesso é somente leitura."};
  const parsed=programSchema.safeParse(input);if(!parsed.success)return {ok:false as const,error:programValidationMessage(parsed.error.issues)};
  const data=await saveProgram(parsed.data,profile.id);revalidatePath("/admin/programacao");return {ok:true as const,data};
 }catch(e){rethrowIfRedirect(e);return {ok:false as const,error:e instanceof Error?e.message:"Não foi possível salvar."};}
}
export async function setAuctionProgramPaused(id:string,paused:boolean) {
 try{const {profile}=await requireAdmin();if(profile.role==="viewer")return {ok:false as const,error:"Seu acesso é somente leitura."};
  const check=programSchema.shape.id.safeParse(id);if(!check.success||typeof paused!=="boolean")return {ok:false as const,error:"Pedido inválido."};
  const {data,error}=await createAdminClient().rpc("set_auction_program_paused",{p_id:id,p_paused:paused,p_actor:profile.id});
  if(error)throw new Error(error.message);
  revalidatePath("/admin/programacao");revalidatePath(`/admin/programacao/${id}`);revalidatePath("/admin/dashboard");
  return {ok:true as const,data:data as {id:string;status:string;pause_state:string;revision:number;command:string|null}};
 }catch(e){rethrowIfRedirect(e);return {ok:false as const,error:e instanceof Error?e.message:"Não foi possível pausar ou retomar o leilão."};}
}
export async function updateAuctionProgramLot(programId:string,lotId:string,patch:unknown) {
 try{const {profile}=await requireAdmin();if(profile.role==="viewer")return {ok:false as const,error:"Seu acesso é somente leitura."};
  const {z}=await import("zod");
  const cents=z.number().int().positive().max(999999900).refine(v=>v%100===0);
  const input=z.object({programId:z.uuid(),lotId:z.uuid(),patch:z.object({
   title:z.string().trim().min(1).max(160).optional(),
   description:z.string().max(1200).optional(),
   startCents:cents.optional(),incrementCents:cents.optional(),
   buyNowCents:cents.nullable().optional(),
   optionCents:z.array(cents).min(2).max(12).nullable().optional(),
  }).strict()}).strict().safeParse({programId,lotId,patch});
  if(!input.success)return {ok:false as const,error:"Confira os dados do lote: valores em reais inteiros e título preenchido."};
  const {data,error}=await createAdminClient().rpc("update_auction_program_lot",
   {p_id:programId,p_lot_id:lotId,p_patch:input.data.patch,p_actor:profile.id});
  if(error)throw new Error(error.message);
  revalidatePath("/admin/programacao");revalidatePath(`/admin/programacao/${programId}`);
  return {ok:true as const,data:data as {id:string;revision:number;position:number}};
 }catch(e){rethrowIfRedirect(e);return {ok:false as const,error:e instanceof Error?e.message:"Não foi possível alterar o lote."};}
}
export async function cancelAuctionProgram(id:string,revision:number) {
 try{const {profile}=await requireAdmin();if(profile.role==="viewer")return {ok:false as const,error:"Seu acesso é somente leitura."};
  const check=programSchema.shape.id.safeParse(id);if(!check.success||!Number.isInteger(revision))return {ok:false as const,error:"Pedido inválido."};
  const {error}=await createAdminClient().rpc("cancel_auction_program",{p_id:id,p_revision:revision,p_actor:profile.id});
  if(error)throw new Error(error.message);revalidatePath("/admin/programacao");return {ok:true as const};
 }catch(e){rethrowIfRedirect(e);return {ok:false as const,error:e instanceof Error?e.message:"Não foi possível cancelar."};}
}
export async function approveAuctionPoll(id:string) {
 try{const {profile}=await requireAdmin();if(profile.role==="viewer")return {ok:false as const,error:"Seu acesso é somente leitura."};
  const check=programSchema.shape.id.safeParse(id);if(!check.success)return {ok:false as const,error:"Pedido inválido."};
  const {data,error}=await createAdminClient().rpc("request_poll_approval",{p_id:id,p_actor:profile.id});
  if(error)throw new Error(error.message);
  revalidatePath("/admin/programacao");revalidatePath(`/admin/programacao/${id}`);revalidatePath("/admin/dashboard");
  return {ok:true as const,data:data as {id:string;status:string;approval_state:string;revision:number;command:string|null}};
 }catch(e){rethrowIfRedirect(e);return {ok:false as const,error:e instanceof Error?e.message:"Não foi possível aprovar a apuração."};}
}

export async function searchVariedadesAction(query:string) {
 try{await requireAdmin();
  if(typeof query!=="string"||query.length>80)return {ok:false as const,error:"Busca inválida."};
  return {ok:true as const,data:await searchVariedades(query)};
 }catch(e){rethrowIfRedirect(e);return {ok:false as const,error:e instanceof Error?e.message:"Não foi possível buscar Variedades."};}
}
