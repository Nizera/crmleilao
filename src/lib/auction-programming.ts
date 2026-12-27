import { z } from "zod";

const cents = z.number().int().positive().max(999999900).refine(v => v % 100 === 0, "Use valores inteiros em reais.");
export type ProgramModality = "text"|"poll";
export const POLL_MAX_DAYS = 7;
export const POLL_DEFAULT_INCREMENT_CENTS = 1000;
export const POLL_DEFAULT_OPTION_COUNT = 5;
export function pollOptionCents(startCents:number,incrementCents:number,count:number){
 return Array.from({length:Math.min(12,Math.max(2,count))},(_,i)=>startCents+i*incrementCents);
}
// Foto do lote no bucket lot-images. Em 27/12/2026 o rascunho real tinha
// 13 fotos agent/, 20 catalogo/ (Prizm/Gold, algumas com ?v=) e 18
// loyalty-rewards/ (Legends) — a regex antiga só aceitava programming/agent/
// uuid e rejeitava 38 dos 51 lotes ao editar/reordenar pela tela, com erro
// genérico de um lote só. Aceitar todas as origens reais, sem ".." nem "/"
// inicial: o vínculo é conferido de novo no banco (save_auction_program).
export const PROGRAM_IMAGE_PATH_RE = /^((programming|agent)\/[\w-]+\/[\w.-]+|catalogo\/[\w-]+\/[\w.-]+(\?v=[\w.-]+)?|loyalty-rewards\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[\w.-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[\w.-]+)$/;
export const programLotSchema = z.object({
  id: z.uuid(), title: z.string().trim().min(1,"Informe o título.").max(160,"O título deve ter até 160 caracteres."), description: z.string().max(1200,"A descrição deve ter até 1.200 caracteres.").default(""),
  imagePath: z.string().regex(PROGRAM_IMAGE_PATH_RE).nullable().default(null),
  imagePaths: z.array(z.string().regex(PROGRAM_IMAGE_PATH_RE)).max(10,"Use até 10 fotos por lote.").default([]),
  startCents: cents, incrementCents: cents, buyNowCents: cents.nullable().default(null),
  optionCents: z.array(cents).min(2,"A enquete precisa de 2 a 12 opções.").max(12,"A enquete precisa de 2 a 12 opções.").nullable().optional().default(null),
  engineLotId: z.string().regex(/^[\w-]{1,64}$/).optional(),
  catalogoIds: z.array(z.uuid()).max(20).default([]),
}).strict().superRefine((l,ctx) => {
  if (l.buyNowCents !== null && (l.buyNowCents <= l.startCents || (l.buyNowCents-l.startCents)%l.incrementCents !== 0)) {
    ctx.addIssue({code:"custom",message:"O imediato precisa ser maior que o inicial e seguir o incremento.",path:["buyNowCents"]});
  }
});
export const programSchema = z.object({
  id:z.uuid(), revision:z.number().int().nonnegative(), title:z.string().trim().min(1,"Informe o nome do leilão.").max(160,"O nome deve ter até 160 caracteres."),
  startsAt:z.iso.datetime({offset:true}), modality:z.enum(["text","poll"],"Escolha a modalidade: texto ou enquete.").default("text"),
  endsAt:z.iso.datetime({offset:true}).nullable().optional().default(null),
  lots:z.array(programLotSchema).max(200), publish:z.boolean(),
}).strict().superRefine((p,ctx) => {
  const starts=Date.parse(p.startsAt);
  if(p.modality==="poll"){
    const ends=p.endsAt?Date.parse(p.endsAt):NaN;
    if(!p.endsAt||!(ends>starts)||ends-starts>POLL_MAX_DAYS*86400000){
      ctx.addIssue({code:"custom",message:"Na enquete, informe o encerramento após o início, em até 7 dias.",path:["endsAt"]});
    }
    p.lots.forEach((l,i)=>{
      const options=l.optionCents;
      const valid=options!==null&&options[0]===l.startCents&&options.every((v,j)=>j===0||(v>options[j-1]&&(v-l.startCents)%l.incrementCents===0));
      if(!valid){
        ctx.addIssue({code:"custom",message:"as opções da enquete devem começar no valor inicial, crescer seguindo o incremento e ter de 2 a 12 valores.",path:["lots",i,"optionCents"]});
      }else if(l.buyNowCents!==null&&l.buyNowCents!==options[options.length-1]){
        ctx.addIssue({code:"custom",message:"na enquete, o imediato deve ser a última opção ou ficar desativado.",path:["lots",i,"buyNowCents"]});
      }
    });
  }else{
    if(p.endsAt!==null)ctx.addIssue({code:"custom",message:"O encerramento só se aplica à enquete. Na modalidade texto, deixe-o vazio.",path:["endsAt"]});
    p.lots.forEach((l,i)=>{
      if(l.optionCents!==null)ctx.addIssue({code:"custom",message:"as opções só se aplicam à enquete. Na modalidade texto, deixe-as vazias.",path:["lots",i,"optionCents"]});
    });
  }
});
export type ProgramInput = z.infer<typeof programSchema>;
export function programValidationMessage(issues:{path:PropertyKey[];message:string}[]){
 const issue=issues[0];if(!issue)return "Confira os dados da programação.";
 const photoLots=Array.from(new Set(issues.filter(i=>i.path[0]==="lots"&&typeof i.path[1]==="number"&&(i.path[2]==="imagePath"||i.path[2]==="imagePaths")).map(i=>String(Number(i.path[1])+1).padStart(2,"0"))));
 if(photoLots.length)return `Foto não reconhecida nos lotes: ${photoLots.join(", ")}. Confira a foto desses lotes antes de salvar.`;
 const field=issue.path.at(-1);const labels:Record<string,string>={title:"título",startCents:"valor inicial",incrementCents:"incremento",buyNowCents:"lance imediato",imagePath:"foto",imagePaths:"fotos",description:"descrição",optionCents:"opções da enquete"};
 if(issue.path[0]==="lots"&&typeof issue.path[1]==="number"){
  const prefix=`Lote ${String(issue.path[1]+1).padStart(2,"0")}`;
  if(field==="title")return `${prefix}: informe o título (até 160 caracteres).`;
  if(field==="startCents"||field==="incrementCents")return `${prefix}: informe o ${labels[String(field)]} em reais inteiros, maior que zero.`;
  if(field==="buyNowCents"||issue.path[2]==="optionCents")return `${prefix}: ${issue.message.charAt(0).toLowerCase()+issue.message.slice(1)}`;
  return `${prefix}: confira ${labels[String(field)]??"os dados informados"}.`;
 }
 if(field==="title")return "Informe o nome do leilão (até 160 caracteres).";
 if(field==="startsAt")return "Informe uma data e um horário válidos para o início.";
 if(field==="endsAt")return issue.message||"Informe o encerramento da enquete após o início, em até 7 dias.";
 if(field==="modality")return "Escolha a modalidade: texto (3 min por lote) ou enquete.";
 return "Confira os dados da programação antes de salvar.";
}
export type ProgramLotInput = z.infer<typeof programLotSchema>;
export type ProgramLot = {
 id:string;position:number;title:string;description:string;image_path:string|null;image_paths?:string[]|null;final_image_path?:string|null;display_image_path?:string|null;
 start_cents:number;increment_cents:number;buy_now_cents:number|null;option_cents:number[]|null;execution_status:string;
 opened_at:string|null;cutoff:string|null;closed_at:string|null;close_reason:string|null;leader_cents:number|null;
 crm_lot_id:string|null;sync_status:string;catalogo_ids?:string[]|null;updated_at:string;poll_issues?:number;leader_label?:string|null;
};

// Todas as fotos de um lote vindo do banco, na ordem, sem perder nenhuma
// origem: image_paths manda, image_path entra se faltar e final/display
// (foto final do agente) nunca é descartada ao abrir para editar — era
// descartada pelo formulário, que só lia image_path/image_paths.
export function programLotImagePaths(l:{image_path?:string|null;image_paths?:string[]|null;final_image_path?:string|null;display_image_path?:string|null}):string[]{
 return Array.from(new Set([...(l.image_paths??[]),...(l.image_path?[l.image_path]:[]),...(l.final_image_path?[l.final_image_path]:[]),...(l.display_image_path?[l.display_image_path]:[])])).slice(0,10);
}
export function programLotInputFromDb(l:ProgramLot):ProgramLotInput{
 const imagePaths=programLotImagePaths(l);
 return {id:l.id,title:l.title,description:l.description,imagePath:imagePaths[0]??null,imagePaths,
  startCents:l.start_cents,incrementCents:l.increment_cents,buyNowCents:l.buy_now_cents,
  optionCents:l.option_cents??null,catalogoIds:l.catalogo_ids??[]};
}
// Normaliza sem reordenar: imagePaths manda na ordem (capa é a primeira);
// imagePath só entra se ainda não estiver na lista.
export function normalizeProgramLotImages<T extends {imagePath:string|null;imagePaths:string[]}>(l:T):T{
 const imagePaths=Array.from(new Set([...l.imagePaths,...(l.imagePath?[l.imagePath]:[])])).slice(0,10);
 return {...l,imagePath:imagePaths[0]??null,imagePaths};
}
export function moveProgramLot<T>(lots:T[],index:number,offset:number):T[]{
 const target=index+offset;if(index<0||target<0||index>=lots.length||target>=lots.length)return lots;
 const next=[...lots];[next[index],next[target]]=[next[target],next[index]];return next;
}
// Clone: ids novos de lote e engineLotId novo por posição, fotos e
// catalogoIds copiados como estão (o banco vincula a foto ao novo programa,
// sem re-upload). Nunca zera foto para "anexar depois".
export function cloneProgramLots(lots:ProgramLotInput[],newProgramId:string,makeId:()=>string=()=>crypto.randomUUID()):ProgramLotInput[]{
 return lots.map((l,i)=>normalizeProgramLotImages({...l,id:makeId(),engineLotId:`${newProgramId}-${i+1}`,
  imagePaths:[...l.imagePaths],catalogoIds:[...(l.catalogoIds??[])],optionCents:l.optionCents?[...l.optionCents]:null}));
}
export function lotsMissingPhoto(lots:{title:string;imagePath:string|null;imagePaths:string[]}[]){
 return lots.map((l,i)=>({position:i+1,title:l.title.trim()||"Sem título",missing:!normalizeProgramLotImages(l).imagePaths.length})).filter(l=>l.missing);
}
export function missingPhotoMessage(lots:{title:string;imagePath:string|null;imagePaths:string[]}[]):string|null{
 const missing=lotsMissingPhoto(lots);if(!missing.length)return null;
 return `Foto obrigatória nos lotes: ${missing.map(l=>`${String(l.position).padStart(2,"0")} — ${l.title}`).join("; ")}. Anexe a foto desses lotes antes de publicar.`;
}
// Publicação cancelada antes de qualquer lote abrir (ou erro do agente na
// publicação) volta a ser rascunho editável/publicável direto, sem clonar.
// Se algum lote abriu, teve lance ou virou arremate, não reabre.
export function canReopenProgramAsDraft(p:{status:string;auction_program_lots:Pick<ProgramLot,"execution_status"|"leader_cents"|"crm_lot_id"|"opened_at">[]}):boolean{
 return (p.status==="cancelled"||p.status==="review")&&p.auction_program_lots.every(l=>
  ["scheduled","cancelled"].includes(l.execution_status)&&l.leader_cents===null&&!l.crm_lot_id&&!l.opened_at);
}
export type ProgramPauseState = "running"|"pausing"|"paused"|"resuming";
export type AuctionProgram = {
 id:string;title:string;starts_at:string;modality:ProgramModality;ends_at:string|null;status:string;revision:number;source:string;group_jid:string;
 pause_state?:ProgramPauseState;approval_state?:PollApprovalState;
 updated_at:string;error_code:string|null;auction_program_lots:ProgramLot[];
};
export type LiveAuctionProgram = Pick<AuctionProgram,"id"|"title"|"status"|"starts_at"|"modality"|"revision"> & {pause_state:ProgramPauseState};
export const PAUSE_LABELS:Record<ProgramPauseState,string> = {
 running:"Em andamento",pausing:"Pausando… aguardando o agente",paused:"Pausado",resuming:"Retomando… aguardando o agente",
};
export function pauseStateOf(p:{pause_state?:string|null}):ProgramPauseState {
 return p.pause_state==="pausing"||p.pause_state==="paused"||p.pause_state==="resuming"?p.pause_state:"running";
}
// Publicado/ativo: pode pausar/retomar. Rascunho, concluído, cancelado e revisão, não.
export function canToggleProgramPause(p:{status:string}) {
 return ["pending","scheduled","running"].includes(p.status);
}
// Dashboard: só aparece com o leilão rolando (em andamento) ou pausado/pausando/retomando.
export function programShowsOnDashboard(p:{status:string;pause_state?:string|null}) {
 return p.status==="running"||(canToggleProgramPause(p)&&pauseStateOf(p)!=="running");
}
export function nextPauseAction(p:{pause_state?:string|null}):"pause"|"resume" {
 return ["pausing","paused"].includes(pauseStateOf(p))?"resume":"pause";
}
export type PollApprovalState = "none"|"requested"|"approved";
export function approvalStateOf(p:{approval_state?:string|null}):PollApprovalState {
 return p.approval_state==="requested"||p.approval_state==="approved"?p.approval_state:"none";
}
// Botão de aprovar apuração: só enquete publicada/ativa ou em apuração,
// ainda não aprovada. A prontidão (todos em revisão, sem pendência) é
// conferida à parte para habilitar/desabilitar o clique.
export function canRequestPollApproval(p:{modality:string;status:string;approval_state?:string|null}) {
 return p.modality==="poll"&&["pending","scheduled","running","review"].includes(p.status)&&approvalStateOf(p)!=="approved";
}
export function pollTallyReady(lots:{execution_status:string;poll_issues?:number}[]) {
 return lots.length>0&&lots.every(l=>["review","closed","cancelled"].includes(l.execution_status))
  &&lots.some(l=>l.execution_status==="review")
  &&lots.every(l=>(l.poll_issues??0)===0);
}
export const PROGRAM_LABELS:Record<string,string> = {
 draft:"Rascunho",pending:"Aguardando agente",scheduled:"Agendado",running:"Em andamento",completed:"Concluído",
 cancelled:"Cancelado",cancelling:"Cancelando",review:"Revisão necessária",
};
export const EXECUTION_LABELS:Record<string,string> = {
 scheduled:"Na fila",opening:"Publicando",open:"Em disputa",closing:"Encerrando",review:"Apuração pronta",closed:"Encerrado",cancelled:"Cancelado",interrupted:"Interrompido",
};
export function programStats(programs:AuctionProgram[]) {
 const lots=programs.flatMap(p=>p.auction_program_lots);
 return {total:lots.length,open:lots.filter(l=>["open","opening","closing"].includes(l.execution_status)).length,
   sold:lots.filter(l=>l.execution_status==="closed"&&l.leader_cents!==null).length,
   amount:lots.filter(l=>l.execution_status==="closed").reduce((s,l)=>s+(l.leader_cents??0),0),
   pending:lots.filter(l=>l.sync_status==="review"||l.execution_status==="review"||(l.execution_status==="closed"&&l.sync_status==="pending")).length};
}
export function programImagesReady(lots:{execution_status:string;sync_status:string;leader_cents:number|null;crm_lot_id:string|null}[]){
 return lots.every(l=>["closed","cancelled"].includes(l.execution_status)&&["registered","synced"].includes(l.sync_status)&&(l.leader_cents===null||Boolean(l.crm_lot_id)));
}
