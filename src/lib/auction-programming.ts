import { z } from "zod";

const cents = z.number().int().positive().max(999999900).refine(v => v % 100 === 0, "Use valores inteiros em reais.");
export type ProgramModality = "text"|"poll";
export const POLL_MAX_DAYS = 7;
export const POLL_DEFAULT_INCREMENT_CENTS = 1000;
export const POLL_DEFAULT_OPTION_COUNT = 5;
export function pollOptionCents(startCents:number,incrementCents:number,count:number){
 return Array.from({length:Math.min(12,Math.max(2,count))},(_,i)=>startCents+i*incrementCents);
}
// Foto do lote: upload da programação, foto do agente ou foto legada do
// catálogo de Variedades (uuid/arquivo no bucket lot-images).
export const PROGRAM_IMAGE_PATH_RE = /^((programming|agent)\/[\w-]+\/[\w.-]+|catalogo\/(prizm|gold-crumple)\/[\w.-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[\w.-]+)$/;
// Item do catálogo/estoque escolhido por código (seletor Prizm/Gold Crumple e
// "Montar lote" do Estoque): o banco resolve para catalogo_ids ao salvar e
// reserva o saldo do item controlado (ver migração 20261227130000).
export const catalogoCodigoSchema = z.object({
  formato: z.enum(["prizm","gold_crumple","legends"]),
  codigo: z.string().trim().min(1).max(40),
}).strict();
export type CatalogoCodigo = z.infer<typeof catalogoCodigoSchema>;
export const programLotSchema = z.object({
  id: z.uuid(), title: z.string().trim().min(1,"Informe o título.").max(160,"O título deve ter até 160 caracteres."), description: z.string().max(1200,"A descrição deve ter até 1.200 caracteres.").default(""),
  imagePath: z.string().regex(PROGRAM_IMAGE_PATH_RE).nullable().default(null),
  imagePaths: z.array(z.string().regex(PROGRAM_IMAGE_PATH_RE)).max(10,"Use até 10 fotos por lote.").default([]),
  startCents: cents, incrementCents: cents, buyNowCents: cents.nullable().default(null),
  optionCents: z.array(cents).min(2,"A enquete precisa de 2 a 12 opções.").max(12,"A enquete precisa de 2 a 12 opções.").nullable().optional().default(null),
  engineLotId: z.string().regex(/^[\w-]{1,64}$/).optional(),
  catalogoIds: z.array(z.uuid()).max(20).default([]),
  catalogoCodigos: z.array(catalogoCodigoSchema).max(20).default([]),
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
