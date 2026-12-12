import "server-only";
import { createHash,randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { agentWinnerCandidates } from "@/lib/agent-auction";
import { brazilianCustomerPhoneCandidates } from "@/lib/phone";
import { SERVICE_OPERATORS,lotOperationFields,raffleOperationFields,type ServiceActor,type ServiceRequest } from "./agent-service";
import { raffleSchema } from "@/lib/raffles";
import { generateInviteToken,hashInviteToken } from "@/lib/invites";
import { agentAccess } from "./agent-access-server";
import { siteUrl } from "./lots";

const money=(n:unknown)=>Number(n??0).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const panel=()=>`${(process.env.CRM_AGENT_SITE_URL??siteUrl()).replace(/\/+$/,"")}/painel`;
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const day=(s:unknown)=>s?new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",dateStyle:"short"}).format(new Date(String(s))):"não informado";
const period=(r:ServiceRequest)=>r.from||r.to?`${r.from?day(r.from+'T12:00:00-03:00'):"início do histórico"} a ${r.to?day(r.to+'T12:00:00-03:00'):"hoje"}`:"todo o histórico";
const literal=(s:string)=>s.replace(/[\\%_]/g,c=>'\\'+c);
async function findCustomers(db:ReturnType<typeof createAdminClient>,query:string,page=1,countOnly=false){
 let q=db.from('customers').select('id,name,phone_e164,email,auth_user_id,updated_at',{count:'exact',head:countOnly});
 const value=query.trim();
 if(value.includes('@'))q=q.ilike('email',literal(value));
 else if(value&&/^[+\d\s().-]+$/.test(value)){const phones=brazilianCustomerPhoneCandidates(value);q=q.in('phone_e164',phones.length?phones:['invalid']);}
 else if(value)q=q.ilike('name','%'+literal(value)+'%');
 if(!countOnly)q=q.order('name').order('id').range((page-1)*10,page*10-1);
 const result=await q;if(result.error)throw new Error('Não consegui consultar os clientes agora. Tente novamente em instantes.');
 return {items:result.data??[],count:result.count??0};
}
export async function customerTool(request:ServiceRequest,actor:ServiceActor){
 const db=createAdminClient();const admin=request.scope==='admin';
 if(['customers','customer_count'].includes(request.action)){
  if(!actor.profile)throw new Error('Essa consulta é administrativa. Seu número precisa de vínculo ativo no CRM.');
  if(request.from||request.to||request.status)return {text:'A consulta de clientes disponível é geral ou por nome, e-mail e telefone. Filtros por período ou situação de bloqueio ainda não estão disponíveis nessa contagem.'};
  const found=await findCustomers(db,request.query,request.page,request.action==='customer_count');
  if(request.action==='customer_count')return {text:`${request.query?'Clientes encontrados para esse filtro':'Total de clientes cadastrados'}: ${found.count}.`,count:found.count};
  const text=`Encontrei ${found.count} cliente(s)${request.query?' para esse filtro':''}.`+
   (found.items.length?'\n'+found.items.map((c,i)=>`${(request.page-1)*10+i+1}. ${c.name??'Sem nome'} · ${c.phone_e164}${c.email?' · '+c.email:''}`).join('\n'):'\nConfira o nome, e-mail ou telefone informado.')+
   (request.page*10<found.count?'\nDiga “ver mais” para continuar.':'');
  return {text,count:found.count,choices:found.items.map(c=>({id:c.id,name:c.name,phone_e164:c.phone_e164})),choicesRendered:true,choiceField:'customerId'};
 }
 if(admin&&!actor.profile)throw new Error('Essa consulta é administrativa. Seu número precisa de vínculo ativo no CRM.');
 if(!admin&&(!actor.customer||actor.conflict))return {text:'Preciso confirmar seu cadastro com a equipe antes de consultar seus dados.'};
 if(request.action==='lot_details'){
  const code=request.query.trim().toUpperCase();if(!/^[\w-]{1,80}$/.test(code))return {text:'Qual é o código do lote que deseja consultar?',awaitingQuery:'lot_details'};
  let q=db.from('lots').select('id,code,customer_id,title,status,arremate_value,auction_date,payment_expired_at,paid_at').eq('code',code);
  if(!admin)q=q.eq('customer_id',actor.customer!.id);
  const {data,error}=await q.maybeSingle();if(error)throw new Error('Não consegui consultar esse lote agora.');
  if(!data)return {text:'Não encontrei esse lote nos registros que você pode consultar. Confira o código.',lotCode:code};
  const labels:Record<string,string>={pending_payment:'aguardando pagamento',paid:'pago',cancelled:'cancelado',shipped:'enviado',delivered:'entregue'};
  let text=`Lote ${data.code} · ${data.title}\nSituação atual: ${labels[data.status]??data.status}. Valor: ${money(data.arremate_value)}.`;
  if(data.status==='cancelled')text+=data.payment_expired_at?`\nHá registro de expiração do prazo de pagamento em ${day(data.payment_expired_at)}.`:'\nNão há motivo estruturado de cancelamento nesse registro. Não consigo atribuir uma causa apenas pelo status.';
  else text+='\nEsse lote não consta como cancelado.';
  if(admin){const note=await db.from('internal_notes').select('body').eq('entity_type','lot').eq('entity_id',data.id).maybeSingle();
   if(note.error)text+='\nA observação interna não pôde ser consultada agora.';else if(note.data?.body)text+='\nObservação interna da equipe: '+String(note.data.body).slice(0,1000);
  }
  return {text,lotCode:data.code,historyText:`Consulta do lote ${data.code}: situação atual ${labels[data.status]??data.status}. Observações internas não incluídas no contexto do modelo.`};
 }
 if(request.action==='customer_status'){
  let customer=actor.customer;
  if(admin){
   const target=request.fields?.targetId;
   if(target!==undefined){const valid=lotOperationFields.parse({targetId:target});const row=await db.from('customers').select('id,name,phone_e164,auth_user_id').eq('id',valid.targetId!).maybeSingle();if(row.error)throw new Error('Consulta de cadastro indisponível.');customer=row.data;}
   else if(request.query){const found=await findCustomers(db,request.query);if(found.count!==1)return {text:found.count?'Qual desses clientes você quer consultar?':'Não encontrei esse cadastro. Confira nome, e-mail ou telefone.',choices:found.items.map(c=>({id:c.id,name:c.name,phone_e164:c.phone_e164})),choiceField:'targetId',awaitingQuery:'customer_status'};customer=found.items[0];}
   else return {text:'De qual cliente você quer consultar o bloqueio ou as advertências?',awaitingQuery:'customer_status'};
  }
  if(!customer)return {text:'Cadastro não encontrado. Confira os dados.'};
  const state=await db.from('customer_access_state').select('warning_count,blocked_at').eq('customer_id',customer.id).maybeSingle();
  if(state.error)throw new Error('Não consegui conferir bloqueio e advertências agora.');
  let text=`${admin?'Cadastro de':'Seu cadastro:'} ${customer.name??customer.phone_e164}\nSituação atual — bloqueio por advertências: ${state.data?.blocked_at?'sim':'não'}.\nAdvertências: ${state.data?.warning_count??0}.\nConta de acesso: ${customer.auth_user_id?'cadastrada':'ainda não ativada'}.`;
  if(state.data?.blocked_at)text+='\nO painel permanece restrito pelas advertências.';
  if(admin){const events=await db.from('customer_access_events').select('kind,reason,created_at').eq('customer_id',customer.id).order('created_at',{ascending:false}).limit(1);
   if(events.error)text+='\nO histórico de advertências não pôde ser consultado agora.';else if(events.data?.length)text+=`\nÚltimo registro (${day(events.data[0].created_at)}): ${events.data[0].reason}`;
  }
  return {text,customerId:customer.id,historyText:'Cadastro, bloqueio e advertências consultados no CRM. O histórico interno de advertências não foi incluído no contexto do modelo.'};
 }
 throw new Error('Consulta indisponível.');
}
export async function serviceActor(request:ServiceRequest):Promise<ServiceActor>{
 const db=createAdminClient();const candidates=agentWinnerCandidates({participant:request.participant,participantAlt:request.participantAlt,cents:1});
 if(!candidates.length)return {phone:null,role:"visitor",profile:null,customer:null,conflict:false};
 const phone=SERVICE_OPERATORS.find(p=>candidates.some(c=>brazilianCustomerPhoneCandidates('+'+p).includes(c)))??candidates[0].slice(1);
 const [customers,binding]=await Promise.all([
  db.from("customers").select("id,name,phone_e164,auth_user_id").in("phone_e164",candidates),
  db.from("agent_operator_bindings").select("profile:admin_profiles(id,name,role)").eq("phone",phone).eq("active",true).maybeSingle(),
 ]);
 if(customers.error||binding.error)throw new Error("Não consegui conferir seu acesso agora. Tente novamente em instantes.");
 const raw=binding.data?.profile;const profile=(Array.isArray(raw)?raw[0]:raw) as ServiceActor["profile"];
 const customer=customers.data.length===1?customers.data[0]:null;
 return {phone,profile,customer,conflict:customers.data.length>1,role:profile?"admin":SERVICE_OPERATORS.includes(phone as typeof SERVICE_OPERATORS[number])?"operator":customer?"customer":"visitor"};
}
function requireWriter(actor:ServiceActor){if(!actor.profile||!["owner","staff"].includes(actor.profile.role))throw new Error("Seu perfil não permite alterações pelo agente. Confira o vínculo e as permissões no CRM.");}
function formatReport(topic:string,data:Record<string,unknown>,request:ServiceRequest){
 const rows=(data.items??[]) as Record<string,unknown>[];const total=Number(data.count??rows.length);
 const labels:Record<string,string>={pending_payment:"aguardando pagamento",paid:"pago",approved:"confirmado",pending:"pendente",in_process:"em processamento",shipped:"enviado",delivered:"entregue",cancelled:"cancelado",released:"aguardando postagem",posted:"postado",draft:"rascunho",open:"em andamento",paused:"pausada",closed:"encerrada",refunded:"estornado"};
 if(topic==="revenue")return `Resumo do leilão — ${period(request)}:\nArrematado (não cancelado): ${money(data.sold)}\nSaldo pendente desses lotes: ${money(data.pending)}\nRecebido em cobranças aprovadas: ${money(data.received)}\n${data.refundTrackingAvailable===false?'Estornos: o CRM não distingue estornos de outras rejeições; total separado indisponível.':`Estornos com registro atualizado no período: ${money(data.refunded)}`}\n\nArremates usam a data do leilão; recebimentos usam a aprovação. O recebido inclui frete e não desconta taxas. Cobranças e lotes não foram somados como duas receitas.`;
 const titles:Record<string,string>={lots:"Arremates",pending:"Lotes pendentes de pagamento",payments:"Cobranças",shipments:"Envios",prizes:"Prêmios",customers:"Clientes encontrados",raffles:"Rifas",stock:"Estoque"};
 let text=`${titles[topic]} — ${period(request)}${data.count!==undefined?` · ${total} registro(s)`:""}.`;
 if(data.amount!==undefined)text+=`\n${topic==='payments'?'Confirmado nas cobranças listadas':'Total não cancelado'}: ${money(data.amount)}.`;
 if(data.pendingAmount!==undefined)text+=`\nPendente: ${money(data.pendingAmount)}.`;
 if(topic==='payments')text+=`\nPeríodo pela ${request.status==='paid'?'data de aprovação':'criação das cobranças'}.`;
 if(topic==='shipments')text+='\nPeríodo pela postagem, ou pela data prevista quando ainda não postado.';
 if(!rows.length)return text+'\nNenhum registro encontrado para esse filtro.';
 text+='\n\n'+rows.map((r,i)=>{
  const owner=request.scope==='admin'&&r.customer_name?` · ${r.customer_name}`:'';
  if(topic==='lots'||topic==='pending')return `${r.code} · ${r.title} · ${money(r.arremate_value)} · ${labels[String(r.status)]??r.status}${owner}`;
  if(topic==='payments')return `${r.code} · ${money(r.amount)} · ${labels[String(r.status)]??'confira no painel'}${owner}${r.expires_at?` · vencimento ${day(r.expires_at)}`:''}`;
  if(topic==='shipments')return `${r.code} · ${labels[String(r.status)]??r.status}${owner}${r.tracking_code?`\nRastreio: ${r.tracking_code}${r.tracking_url?` · ${r.tracking_url}`:''}`:' · sem rastreio registrado'}`;
  if(topic==='prizes')return `Cota ${r.number} · ${r.title} · ${r.campaign_title}`;
  if(topic==='customers')return `${i+1}. ${r.name??'Sem nome'} · ${r.phone_e164}`;
  if(topic==='raffles')return `${i+1}. ${r.title} · ${labels[String(r.status)]??r.status} · ${r.total_numbers} cotas · ${money(r.unit_price)}`;
  return `${r.name} · ${r.color} · ${r.qty_on_hand} unidade(s)`;
 }).join('\n');
 if((data.count!==undefined&&request.page*10<total)||(data.count===undefined&&rows.length===10))text+='\n\nDiga “ver mais” para continuar.';
 return text;
}

async function prepareOperation(request:ServiceRequest,actor:ServiceActor){
 requireWriter(actor);const db=createAdminClient();const key=`${actor.phone}:${request.messageId}:prepare`;
 const existing=await db.from('agent_service_operations').select('id,preview,status').eq('request_key',key).maybeSingle();
 if(existing.error)throw new Error('Não foi possível conferir a operação.');
 // A retry never creates a second operation. Tokens are not recoverable from the database.
 if(existing.data)return {text:existing.data.status==='executed'?'Essa operação já foi executada. Consulte o resultado no CRM.':'Essa operação já foi preparada. Peça para revisar novamente se a confirmação não estiver mais disponível.'};
 const kind=request.kind;if(!kind)throw new Error('Qual operação você quer preparar?');
 let payload:Record<string,unknown>={},preview='';const missing:string[]=[];
 let choices:Record<string,unknown>[]=[];
 if(kind==='create_raffle'||kind==='publish_raffle'){
  const f=raffleOperationFields.parse(request.fields??{});
  if(kind==='publish_raffle'){
   if(!f.targetId){const found=await db.from('raffle_campaigns').select('id,title,status').ilike('title','%'+(f.query??f.title??'')+'%').is('archived_at',null).limit(10);if(found.error)throw new Error('Consulta de rifas indisponível.');choices=found.data;if(choices.length!==1)return {text:'Qual rifa você quer publicar? Escolha pelo número da lista.',choices,choiceField:'targetId'};f.targetId=String(choices[0].id);}
   const row=await db.from('raffle_campaigns').select('*').eq('id',f.targetId).single();
   if(row.error||!row.data)throw new Error('Rifa não encontrada.');if(row.data.campaign_format&&row.data.campaign_format!=='traditional')throw new Error('Esse formato de rifa continua restrito ao fluxo permitido no painel.');
   payload={targetId:row.data.id,expectedCampaign:row.data};preview=`Publicar a rifa “${row.data.title}”. Ela ficará disponível para participação.`;
  }else{
   if(!f.title)missing.push('título');if(!f.description||f.description.length<10)missing.push('descrição com pelo menos 10 caracteres');
   if(!f.totalNumbers)missing.push('quantidade de cotas');if(!f.unitCents)missing.push('valor de cada cota');if(!f.drawRules||f.drawRules.length<10)missing.push('regras do sorteio');
   if(!f.prizeTitle)missing.push('prêmio principal');
   if(missing.length){const nextField=!f.title?'title':!f.description||f.description.length<10?'description':!f.totalNumbers?'totalNumbers':!f.unitCents?'unitCents':!f.drawRules||f.drawRules.length<10?'drawRules':'prizeTitle';
    const prompts:Record<string,string>={title:'Qual é o título da rifa?',description:'Como você quer descrever a rifa? Use pelo menos 10 caracteres.',totalNumbers:'Quantas cotas a rifa terá?',unitCents:'Qual é o valor de cada cota?',drawRules:'Quais são as regras do sorteio? Use pelo menos 10 caracteres.',prizeTitle:'Qual é o prêmio principal?'};
    return {text:prompts[nextField],missing,nextField};} 
   const raffle=raffleSchema.parse({title:f.title,description:f.description,total_numbers:f.totalNumbers,unit_price:f.unitCents!/100,
    selection_mode:f.selectionMode??'both',draw_method:f.drawMethod??'external',draw_rules:f.drawRules,shipping_date:f.shippingDate??null,
    image_url:'',hide_winning_numbers:false,min_quantity:1,max_quantity:Math.min(f.totalNumbers!,1000)});
   payload={raffle,prizeTitle:f.prizeTitle};preview=`Criar a rifa “${raffle.title}” em rascunho: ${raffle.total_numbers} cotas a ${money(raffle.unit_price)}, prêmio principal “${f.prizeTitle}”.\nRegras: ${raffle.draw_rules}\nSeleção: ${raffle.selection_mode}; sorteio: ${raffle.draw_method}.`;
  }
 }else{
  const f=lotOperationFields.parse(request.fields??{});
  if(kind==='create_lot'){
   let customer:Record<string,unknown>|null=null;
   if(f.customerId){const found=await db.from('customers').select('id,name,phone_e164,updated_at').eq('id',f.customerId).maybeSingle();if(found.error)throw new Error('Consulta de cliente indisponível.');customer=found.data;}
   else if(f.customerPhone){const candidates=brazilianCustomerPhoneCandidates(f.customerPhone);if(!candidates.length)throw new Error('Informe o telefone do cliente com DDD.');const found=await db.from('customers').select('id,name,phone_e164,updated_at').in('phone_e164',candidates);if(found.error)throw new Error('Consulta de cliente indisponível.');if(found.data.length>1)return {text:'Encontrei mais de um cadastro para as variantes desse número. Escolha qual usar.',choices:found.data,choiceField:'customerId',nextField:'customer'};customer=found.data[0]??null;if(!customer)payload.candidates=candidates;}
   else if(f.customerEmail||f.customerQuery){const found=await findCustomers(db,f.customerEmail??f.customerQuery!);choices=found.items;if(found.count!==1)return {text:choices.length?'Qual desses clientes? Responda com o número.':'Não encontrei esse cadastro. Informe o telefone com DDD para criar o cadastro, se necessário.',choices,choiceField:'customerId',nextField:'customer'};customer=choices[0];}
   else missing.push('cliente (nome ou telefone)');
   if(f.customerId&&!customer)throw new Error('Cliente não encontrado.');
   if(!f.title)missing.push('título do lote');if(!f.amountCents)missing.push('valor do arremate');if(!f.auctionDate)missing.push('data do leilão');
   if(!request.mediaId)missing.push('foto');
   if(missing.length){
    const nextField=!customer&&!f.customerPhone?'customer':!f.title?'title':!f.amountCents?'amountCents':!f.auctionDate?'auctionDate':'mediaId';
    const prompts:Record<string,string>={customer:'Qual é o nome, e-mail ou telefone do cliente?',title:'Qual é o título do lote?',amountCents:'Qual é o valor do arremate? Ele precisa ser maior que zero.',auctionDate:'Qual é a data do leilão?',mediaId:'Envie a foto deste lote, por favor.'};
    return {text:prompts[nextField],missing,nextField,resolvedFields:customer?{customerId:customer.id}:undefined};
   }
   const media=await db.from('agent_service_media').select('path').eq('id',request.mediaId!).eq('phone',actor.phone!).maybeSingle();if(!media.data||media.error)throw new Error('A foto precisa ser recebida nesta conversa.');
   const settings=await db.from('app_settings').select('shipping_weekday').eq('id',true).single();if(settings.error)throw new Error('Configuração de envio indisponível.');
   const token=generateInviteToken();payload={...payload,customerId:customer?.id,customerUpdatedAt:customer?.updated_at,customerName:f.customerName,
    title:f.title,description:f.description??'',amountCents:f.amountCents,auctionDate:f.auctionDate,imagePath:media.data.path,
    shippingWeekday:settings.data.shipping_weekday,inviteToken:token,inviteHash:hashInviteToken(token)};
   preview=`Registrar lote “${f.title}” para ${customer?`${customer.name??'cliente'} (${customer.phone_e164})`:`novo cliente ${f.customerName??''} (${f.customerPhone})`} por ${money(f.amountCents!/100)}, leilão de ${f.auctionDate}. Foto recebida; envio pela configuração atual. Um cadastro novo ou sem acesso poderá receber convite no privado.`;
  }else if(kind==='edit_customer'){
   if(!f.targetId&&(f.customerQuery||f.customerPhone)){
    let query=db.from('customers').select('id,name,phone_e164,updated_at').limit(10);
    if(f.customerPhone){const phones=brazilianCustomerPhoneCandidates(f.customerPhone);if(!phones.length)throw new Error('Informe o telefone do cliente com DDD.');query=query.in('phone_e164',phones);}
    else query=query.ilike('name','%'+f.customerQuery+'%');
    const found=await query;if(found.error)throw new Error('Consulta de cliente indisponível.');
    if(found.data.length!==1)return {text:found.data.length?'Qual desses cadastros deseja alterar?':'Não encontrei esse cadastro. Confira o nome ou telefone.',choices:found.data,choiceField:'targetId'};
    f.targetId=found.data[0].id;
   }
   if(!f.targetId){missing.push('cliente exato');return {text:'Consulte o cliente primeiro e escolha qual cadastro quer alterar.',missing};}
   if(!f.name&&!f.email)return {text:'Informe o novo nome ou e-mail. Telefone, endereço e dados sensíveis seguem pelo painel.',missing:['alteração']};
   const row=await db.from('customers').select('id,name,phone_e164,updated_at').eq('id',f.targetId).single();if(row.error)throw new Error('Cliente não encontrado.');
   payload={targetId:row.data.id,expectedUpdatedAt:row.data.updated_at,name:f.name,email:f.email};preview=`Alterar cadastro ${row.data.name??row.data.phone_e164}: ${f.name?`nome → ${f.name}`:''}${f.email?` e-mail → ${f.email}`:''}.`;
  }else{
   let q=db.from('lots').select('id,code,title,arremate_value,status,updated_at').limit(10);
   if(f.targetId)q=q.eq('id',f.targetId);else if(f.code)q=q.eq('code',f.code);else if(f.title)q=q.ilike('title','%'+f.title+'%');else return {text:'Qual é o código do lote que deseja alterar?',missing:['código do lote']};
   const found=await q;if(found.error)throw new Error('Consulta do lote indisponível.');
   if(found.data.length!==1)return {text:'Escolha o lote exato da lista.',choices:found.data,choiceField:'targetId'};
   const row=found.data[0];if(kind==='edit_lot'&&!f.title&&!f.description&&!f.amountCents)return {text:'Qual alteração deseja fazer no lote?',missing:['alteração']};
   payload={targetId:row.id,expectedUpdatedAt:row.updated_at,...(kind==='edit_lot'?{title:f.title,description:f.description,amountCents:f.amountCents}:{})};
   preview=kind==='cancel_lot'?`Cancelar o lote ${row.code} — ${row.title}, ${money(row.arremate_value)}.`:`Alterar lote ${row.code}: ${f.title?`título → ${f.title}; `:''}${f.amountCents?`valor → ${money(f.amountCents/100)}; `:''}${f.description!==undefined?`descrição → ${f.description}`:''}`;
  }
 }
 const token=randomBytes(32).toString('base64url');
 const saved=await db.from('agent_service_operations').insert({request_key:key,phone:actor.phone!,profile_id:actor.profile!.id,kind,payload,preview,token_hash:digest(token)}).select('id,expires_at').single();
 if(saved.error)throw new Error('Não foi possível preparar a confirmação.');
 return {text:preview+'\n\nPosso confirmar essa operação? A revisão vale por 5 minutos.',operationId:saved.data.id,token,expiresAt:saved.data.expires_at};
}

export async function runService(request:ServiceRequest){
 const actor=await serviceActor(request);const db=createAdminClient();const meta={role:actor.role,name:actor.profile?.name??actor.customer?.name,canWrite:Boolean(actor.profile&&actor.profile.role!=='viewer'),customerLinked:Boolean(actor.customer),conflict:actor.conflict};
 if(request.action==='identity')return {identity:meta};
 if(['customers','customer_count','customer_status','lot_details'].includes(request.action))return customerTool(request,actor);
 if(request.action==='delivery_ack'){
  if(!request.deliveryId||!request.deliveryStatus)throw new Error('Confirmação de envio inválida.');
  let q=db.from('agent_access_deliveries').update({status:request.deliveryStatus,updated_at:new Date().toISOString()}).eq('id',request.deliveryId).eq('status','pending');
  if(!actor.profile){if(!actor.customer)throw new Error('Cadastro não identificado.');q=q.eq('customer_id',actor.customer.id);}
  const result=await q;if(result.error)throw new Error('Não foi possível registrar a entrega.');return {text:'Entrega registrada.'};
 }
 if(request.action==='upload'){
  requireWriter(actor);if(!request.base64)throw new Error('Foto ausente.');const bytes=Buffer.from(request.base64,'base64');
  const jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(!bytes.length||bytes.length>3_000_000||(!jpeg&&!png))throw new Error('Envie uma foto JPEG ou PNG de até 3 MB.');
  const key=`${actor.phone}:${request.messageId}:media`;const exists=await db.from('agent_service_media').select('id').eq('request_key',key).maybeSingle();if(exists.error)throw new Error('Consulta de foto indisponível.');if(exists.data)return {mediaId:exists.data.id};
  const path=`agent-service/${actor.phone}/${digest(bytes.toString('base64'))}.${jpeg?'jpg':'png'}`;
  const uploaded=await db.storage.from('lot-images').upload(path,bytes,{contentType:jpeg?'image/jpeg':'image/png',upsert:true});if(uploaded.error)throw new Error('Não foi possível salvar a foto.');
  const saved=await db.from('agent_service_media').insert({request_key:key,phone:actor.phone,path}).select('id').single();if(saved.error)throw new Error('Não foi possível vincular a foto.');return {mediaId:saved.data.id};
 }
 if(request.action==='prepare')return prepareOperation(request,actor);
 if(request.action==='confirm'||request.action==='cancel_operation'){
  requireWriter(actor);if(!request.operationId||!request.token)throw new Error('Peça uma revisão antes de confirmar.');
  if(request.action==='cancel_operation'){
   const cancelled=await db.from('agent_service_operations').update({status:'cancelled'}).eq('id',request.operationId).eq('phone',actor.phone!).eq('profile_id',actor.profile!.id).eq('token_hash',digest(request.token)).eq('status','pending').select('id').maybeSingle();
   if(cancelled.error)throw new Error('Não foi possível cancelar.');
   if(!cancelled.data){const current=await db.from('agent_service_operations').select('status').eq('id',request.operationId).eq('phone',actor.phone!).eq('profile_id',actor.profile!.id).eq('token_hash',digest(request.token)).maybeSingle();
    if(current.error||!current.data)throw new Error('Operação não encontrada para esta confirmação.');
    if(current.data.status==='executed')return {text:'Essa operação já foi executada no CRM. Cancelar a conversa não desfaz o registro; consulte o resultado antes de outra alteração.',executed:true};
   }
   return {text:'Operação cancelada. Nenhuma alteração pendente dessa operação será executada.'};
  }
  const {data,error}=await db.rpc('execute_agent_operation',{p_id:request.operationId,p_phone:actor.phone,p_hash:digest(request.token)});
  if(error)throw new Error(error.message);
  let notify;
  if(data.kind==='create_lot'&&data.customerId){const access=await agentAccess(data.customerId,'operation:'+request.operationId);if(access.inviteUrl){const customer=await db.from('customers').select('phone_e164').eq('id',data.customerId).single();if(customer.error)throw new Error('Lote criado; envio do convite está pendente de consulta.');notify={recipient:customer.data.phone_e164.replace(/^\+/,''),text:`Seu lote ${data.code} foi registrado. Preparei seu acesso ao painel: ${access.inviteUrl}\nPor lá você pode completar seu cadastro e acompanhar lotes, pagamentos e envios.`,deliveryId:access.deliveryId};}}
  return {text:`${data.kind==='create_raffle'?'Rifa criada em rascunho':data.kind==='publish_raffle'?'Rifa publicada':data.kind==='create_lot'?'Lote registrado':data.kind==='cancel_lot'?'Lote cancelado':'Alteração registrada'}${data.code?`: ${data.code}`:''}. ${data.kind.includes('raffle')?`${panel().replace('/painel','/admin/rifa')}/${data.id}`:''}`,notify,resultId:data.id,executed:true};
 }
 if(request.action==='handoff'){
  const saved=await db.from('agent_service_cases').upsert({request_key:`${actor.phone??request.participant}:${request.messageId}`,phone:actor.phone??request.participant,customer_id:actor.customer?.id??null,summary:request.summary??'Cliente solicitou atendimento humano.'},{onConflict:'request_key'}).select('id').single();if(saved.error)throw new Error('Não consegui registrar a solicitação agora.');return {text:`Registrei sua solicitação para a equipe. Protocolo ${saved.data.id.slice(0,8)}. O atendimento humano ainda precisa ser feito pela equipe.`};
 }
 if(request.action==='access'){
  if(!actor.customer||actor.conflict)return {text:'Preciso confirmar seu cadastro com a equipe antes de enviar um acesso. Você também pode entrar pelo painel: '+panel()};
  const access=await agentAccess(actor.customer.id,`${actor.phone}:${request.messageId}:access`,true);
  return {text:access.inviteUrl?`Preparei seu acesso ao painel: ${access.inviteUrl}\nPor lá você pode completar seu cadastro e acompanhar lotes, pagamentos e envios.`:access.state==='active'?`Seu acesso já está ativado. Entre pelo painel: ${panel()}`:'Já existe um envio de acesso recente ou aguardando conferência. Confira a conversa; se não chegou, peça ajuda à equipe.',deliveryId:access.deliveryId};
 }
 const adminTopics=['pending','revenue','customers','raffles','stock'];const admin=request.scope==='admin'||adminTopics.includes(request.action);
 if(admin&&!actor.profile)return {text:'Esse pedido é administrativo. O dono precisa vincular seu número a um perfil do CRM em Configuração → Agente.'};
 if(!admin&&(!actor.customer||actor.conflict))return {text:'Preciso confirmar seu cadastro com a equipe antes de consultar seus dados. Não vou mostrar informações de outro cadastro.'};
 const {data,error}=await db.rpc('agent_service_report',{p_customer:admin?null:actor.customer!.id,p_topic:request.action,p_from:request.from??null,p_to:request.to??null,
  p_page:request.page,p_status:request.status??null,p_query:request.query,p_admin_phone:admin?actor.phone:null});
 if(error)throw new Error('Não consegui consultar os dados agora. O histórico foi preservado; tente novamente em instantes.');
 return {text:formatReport(request.action,data,{...request,scope:admin?'admin':'self'})+(!admin?`\n\nVeja os detalhes em ${panel()}`:''),
  choices:admin&&['customers','raffles'].includes(request.action)?data.items:undefined,choicesRendered:true,choiceField:request.action==='customers'?'customerId':'targetId',more:data.count!==undefined?request.page*10<Number(data.count):(data.items?.length===10)};
}
