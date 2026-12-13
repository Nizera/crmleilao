"use server";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/dal";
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
