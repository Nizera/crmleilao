import "server-only";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { safeCommerceNext } from "@/lib/commerce-access";
/** Redirect members to their authenticated equivalent; anonymous visitors stay public. */
export async function redirectCommerceMember(destination: string) {
 // Só precisa do id: getClaims valida o JWT localmente, sem chamar o Auth
 // (getUser) a cada página pública. A autorização continua na query abaixo.
 const db=await createClient();const {data,error}=await db.auth.getClaims();
 const userId=!error?data?.claims?.sub:undefined;
 if(!userId)return;
 const {data:customer}=await db.from('customers').select('id').eq('auth_user_id',userId).maybeSingle();
 if(customer)redirect(safeCommerceNext(destination));
}
