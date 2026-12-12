import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateInviteToken,hashInviteToken,inviteUrl } from "@/lib/invites";
import { siteUrl } from "@/lib/lots";
export async function agentAccess(customerId:string,requestKey:string,explicit=false){
 const token=generateInviteToken();const {data,error}=await createAdminClient().rpc("issue_agent_access",{
  p_customer:customerId,p_request:requestKey,p_token:token,p_hash:hashInviteToken(token),p_explicit:explicit,
 });
 if(error)throw new Error("Não foi possível preparar o acesso agora.");
 return {state:String(data.state),deliveryId:data.deliveryId as string|undefined,
  inviteUrl:data.inviteToken?inviteUrl(data.inviteToken,process.env.CRM_AGENT_SITE_URL??siteUrl()):undefined};
}
