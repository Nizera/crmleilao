import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { SERVICE_OPERATORS } from "@/lib/agent-service";
import { z } from "zod";
import { Button } from "@/components/ui/button";
export const metadata={title:"Agente WhatsApp"};
async function configure(data:FormData){
 "use server";
 const {profile}=await requireAdmin();if(profile.role!=="owner")return;
 const phone=z.enum(SERVICE_OPERATORS).safeParse(data.get('phone'));const id=z.uuid().safeParse(data.get('profile'));
 if(!phone.success||!id.success)return;
 const result=await(await createClient()).from('agent_operator_bindings').upsert({phone:phone.data,profile_id:id.data,active:data.get('active')==='on',updated_at:new Date().toISOString()},{onConflict:'phone'});
 revalidatePath('/admin/configuracao/agente');redirect('/admin/configuracao/agente?'+(result.error?'error=1':'saved=1'));
}
async function resolveCase(data:FormData){
 "use server";
 const {profile}=await requireAdmin();if(!['owner','staff'].includes(profile.role))return;
 const id=z.uuid().safeParse(data.get('id'));if(!id.success)return;
 const result=await createAdminClient().from('agent_service_cases').update({status:'resolved'}).eq('id',id.data).eq('status','open');
 revalidatePath('/admin/configuracao/agente');redirect('/admin/configuracao/agente?'+(result.error?'error=1':'resolved=1'));
}
export default async function Page({searchParams}:{searchParams:Promise<{saved?:string;error?:string;resolved?:string}>}){
 const {profile}=await requireAdmin();const params=await searchParams;const db=createAdminClient();
 const [bindings,profiles,cases,operations]=await Promise.all([
  profile.role==='owner'?db.from('agent_operator_bindings').select('phone,profile_id,active'):Promise.resolve({data:[],error:null}),
  profile.role==='owner'?db.from('admin_profiles').select('id,name,role'):Promise.resolve({data:[],error:null}),
  db.from('agent_service_cases').select('id,phone,summary,status,created_at').eq('status','open').order('created_at',{ascending:false}).limit(20),
  db.from('agent_service_operations').select('id,kind,status,preview,created_at,executed_at').order('created_at',{ascending:false}).limit(20),
 ]);
 const missing=bindings.error||profiles.error||cases.error||operations.error;
 return <main className="mx-auto grid w-full max-w-5xl gap-6 p-4 md:p-6"><header><Link href="/admin/configuracao" className="text-sm underline">← Configurações</Link><h1 className="mt-4 text-3xl font-semibold">Agente WhatsApp</h1><p className="mt-2 text-sm text-muted-foreground">Vínculos da equipe, solicitações de atendimento e histórico de operações. Os papéis continuam sendo os do CRM.</p></header>
 {missing?<p role="alert">O atendimento ainda precisa da ativação da estrutura preparada no banco.</p>:<>
 {params.saved&&<p role="status" className="rounded-lg border p-3 text-sm">Vínculo atualizado. A permissão será conferida novamente no próximo pedido e na confirmação de operações.</p>}{params.resolved&&<p role="status">Solicitação marcada como atendida.</p>}{params.error&&<p role="alert" className="text-sm text-destructive">Não foi possível salvar a alteração.</p>}
 {profile.role==='owner'&&<section className="grid gap-3"><h2 className="text-xl font-semibold">Números da equipe</h2>{SERVICE_OPERATORS.map((phone,index)=>{const row=bindings.data?.find(x=>x.phone===phone);return <form key={phone} action={configure} className="flex flex-wrap items-center gap-4 rounded-xl border bg-card p-4"><input type="hidden" name="phone" value={phone}/><div className="min-w-40"><p className="font-semibold">{['Daniel','Joza','Luizão'][index]}</p><p className="text-sm text-muted-foreground">+{phone}</p></div><label className="grid flex-1 gap-1 text-sm">Perfil do CRM<select name="profile" defaultValue={row?.profile_id??''} required className="min-h-10 rounded-lg border bg-background px-3"><option value="" disabled>Escolha o perfil</option>{profiles.data?.map(p=><option key={p.id} value={p.id}>{p.name??'Sem nome'} · {p.role}</option>)}</select></label><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={row?.active??true}/>Ativo</label><Button type="submit" variant="outline">Salvar vínculo</Button></form>;})}</section>}
 <section className="grid gap-3"><h2 className="text-xl font-semibold">Solicitações para a equipe</h2>{!cases.data?.length?<p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">Nenhum atendimento aguardando nesta fila.</p>:cases.data.map(c=><article className="rounded-xl border p-4" key={c.id}><p className="font-semibold">Protocolo {c.id.slice(0,8)} · +{c.phone}</p><p className="mt-2 whitespace-pre-wrap text-sm">{c.summary}</p><time className="mt-2 block text-xs text-muted-foreground">{new Date(c.created_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</time>{profile.role!=='viewer'&&<form action={resolveCase} className="mt-3"><input type="hidden" name="id" value={c.id}/><Button variant="outline" type="submit">Marcar como atendida</Button></form>}</article>)}</section>
 <section className="grid gap-3"><h2 className="text-xl font-semibold">Operações recentes</h2>{!operations.data?.length?<p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">Nenhuma operação administrativa preparada pelo agente.</p>:operations.data.map(op=><article className="rounded-xl border p-4" key={op.id}><p className="text-sm font-semibold">{op.kind} · {op.status==='executed'?'Executada':op.status==='cancelled'?'Cancelada':'Aguardando confirmação'}</p><p className="mt-2 whitespace-pre-wrap text-sm">{op.preview}</p></article>)}</section>
 </>}
 </main>;
}
