import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { agentAuthorized, agentLotSchema, agentWinnerCandidates } from "@/lib/agent-auction";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateInviteToken, hashInviteToken, inviteUrl } from "@/lib/invites";
import { siteUrl } from "@/lib/lots";
import { agentAccess } from "@/lib/agent-access-server";

export async function POST(request: NextRequest) {
  if (!agentAuthorized(request.headers.get("authorization"), process.env.CRM_AGENT_SECRET)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.length;
        if (length > 4_100_000) {
          await reader.cancel();
          return NextResponse.json({ error: "Foto acima do limite." }, { status: 413 });
        }
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  let input: unknown;
  try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400 }); }
  const parsed = agentLotSchema.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: "Dados do lote inválidos." }, { status: 400 });
  const lot = parsed.data;
  if (!process.env.CRM_AGENT_INSTANCE || !process.env.CRM_AGENT_GROUP_JID ||
      lot.instance !== process.env.CRM_AGENT_INSTANCE || lot.groupJid !== process.env.CRM_AGENT_GROUP_JID) {
    return NextResponse.json({ error: "Instância ou grupo sem autorização." }, { status: 403 });
  }
  const source = `${lot.instance}:${lot.groupJid}:${lot.id}`;
  const db = createAdminClient();
  let imagePath: string | undefined = lot.imagePath;
  const sourceHash=createHash("sha256").update(source).digest("hex");
  let programPhoto:string|null=null;
  if(lot.programId){
    const entry=await db.from("auction_program_lots").select("image_path,engine_lot_id,auction_programs!inner(instance,group_jid)")
      .eq("program_id",lot.programId).eq("id",lot.programLotId!).eq("engine_lot_id",lot.id)
      .eq("auction_programs.instance",lot.instance).eq("auction_programs.group_jid",lot.groupJid).maybeSingle();
    if(entry.error||!entry.data)return NextResponse.json({error:"Lote fora da programação."},{status:403});
    programPhoto=entry.data.image_path;
  }
  if(imagePath&&imagePath!==programPhoto&&!imagePath.startsWith(`agent/${sourceHash}/`))return NextResponse.json({error:"Foto fora do lote autorizado."},{status:403});
  if(programPhoto&&imagePath===programPhoto&&lot.status==="closed"&&lot.winner){
    const destination=`agent/${sourceHash}/${programPhoto.split("/").pop()}`;
    const copy=await db.storage.from("lot-images").copy(programPhoto,destination);
    if(copy.error){const exists=await db.storage.from("lot-images").info(destination);if(exists.error)return NextResponse.json({error:"Não foi possível preservar a foto do arremate."},{status:503});}
    imagePath=destination;
  }
  if (lot.imageBase64) {
    const bytes = Buffer.from(lot.imageBase64, "base64");
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if (!jpeg && !png) return NextResponse.json({ error: "Foto inválida." }, { status: 400 });
    imagePath = `agent/${createHash("sha256").update(source).digest("hex")}/${createHash("sha256").update(bytes).digest("hex")}.${jpeg ? "jpg" : "png"}`;
    const { error } = await db.storage.from("lot-images").upload(imagePath, bytes, {
      contentType: jpeg ? "image/jpeg" : "image/png", upsert: true,
    });
    if (error) return NextResponse.json({ error: "Não foi possível salvar a foto." }, { status: 503 });
  }
  const { imageBase64: omitted, ...payload } = lot;
  void omitted;
  const token = generateInviteToken();
  const { data, error } = await db.rpc("import_agent_auction_lot", {
    p_source: source, p_payload: { ...payload, imagePath },
    p_candidates: agentWinnerCandidates(lot.winner),
    p_token: token, p_token_hash: hashInviteToken(token),
  });
  if (error) return NextResponse.json({ error: "Não foi possível sincronizar o lote." }, { status: 503 });
  if(lot.programId){
    const synced=await db.rpc("record_auction_program_execution",{p_program:lot.programId,p_engine:lot.id,p_lot:data.lotId??null,
      p_state:{...payload,imagePath,syncState:data.state}});
    if(synced.error)return NextResponse.json({error:"Arremate preservado, atualização da programação pendente."},{status:503});
  }
  if (data?.state === "registered") {
    revalidatePath("/admin/lotes");
    revalidatePath("/admin/clientes");
    revalidatePath("/admin/dashboard");
    revalidatePath("/painel", "layout");
  }
  let access:{inviteUrl?:string;deliveryId?:string}={};
  if(process.env.CRM_AGENT_SERVICE_ENABLED==='yes'&&data.state==='registered'){
    const customer=await db.from('lots').select('customer_id').eq('id',data.lotId).single();
    if(customer.error)return NextResponse.json({error:'Lote registrado; consulta de acesso pendente.'},{status:503});
    try{access=await agentAccess(customer.data.customer_id,'auction:'+source);}
    catch{return NextResponse.json({error:'Lote registrado; preparação do acesso pendente.'},{status:503});}
  }
  return NextResponse.json({
    state: data.state, lotId: data.lotId, code: data.code, reason: data.reason,
    imagePath,
    inviteUrl:process.env.CRM_AGENT_SERVICE_ENABLED==='yes'?access.inviteUrl:data.inviteToken ? inviteUrl(data.inviteToken, process.env.CRM_AGENT_SITE_URL ?? siteUrl()) : undefined,
    inviteDeliveryId:access.deliveryId,
  }, { headers: { "Cache-Control": "no-store" } });
}
