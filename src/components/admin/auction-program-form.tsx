"use client";
import { useEffect,useRef,useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { ArrowDown,ArrowUp,ClipboardPaste,ImagePlus,Plus,Sparkles,Trash2,Zap } from "lucide-react";
import { LotStickerPicker } from "@/components/admin/lot-sticker-picker";
import { Button } from "@/components/ui/button";
import { ProgressButton } from "@/components/shared/progress-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { saveAuctionProgram } from "@/app/actions/auction-programming";
import { formatBRL,lotImageUrl } from "@/lib/lots";
import { pollOptionCents,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT,type AuctionProgram,type ProgramLotInput,type ProgramModality } from "@/lib/auction-programming";

const local=(date:string)=>new Date(Date.parse(date)-3*3600000).toISOString().slice(0,16);
async function photo(file:Blob){
 if(!["image/jpeg","image/png","image/webp","image/avif"].includes(file.type))throw new Error("Escolha uma foto JPEG, PNG ou WebP.");
 if(file.size>20_000_000)throw new Error("A foto original deve ter até 20 MB.");
 const bitmap=await createImageBitmap(file);
 try{let blob:Blob|null=null;for(const [edge,quality]of [[1600,.85],[1400,.75],[1100,.65]]){
  const scale=Math.min(1,edge/Math.max(bitmap.width,bitmap.height));const canvas=document.createElement("canvas");
  canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
  const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Não foi possível preparar a foto.");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
  blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/jpeg",quality));canvas.width=canvas.height=0;
  if(blob&&blob.size<400000)break;
 }if(!blob||blob.size>3_000_000)throw new Error("A foto precisa ficar abaixo de 3 MB.");return blob;}finally{bitmap.close();}
}
export function AuctionProgramForm({initial,defaultIncrement,initialDate,presetLotTitle,presetLot}:{initial?:AuctionProgram;defaultIncrement:number;initialDate:string;presetLotTitle?:string;presetLot?:{title:string;startCents:number;imagePath:string|null;catalogoId?:string}}){
 const router=useRouter();const [id]=useState(()=>initial?.id??crypto.randomUUID());
 const [revision,setRevision]=useState(initial?.revision??0);const [title,setTitle]=useState(initial?.title??"Leilão — Os Caras das Legends");
 const [date,setDate]=useState(local(initial?.starts_at??initialDate));
 const [modality,setModality]=useState<ProgramModality>(initial?.modality??"text");
 const [endsDate,setEndsDate]=useState(initial?.ends_at?local(initial.ends_at):"");
 const [lots,setLots]=useState<ProgramLotInput[]>(()=>initial?.auction_program_lots.map(l=>({id:l.id,title:l.title,description:l.description,imagePath:l.image_path,imagePaths:l.image_paths?.length?l.image_paths:(l.image_path?[l.image_path]:[]),startCents:l.start_cents,incrementCents:l.increment_cents,buyNowCents:l.buy_now_cents,optionCents:l.option_cents??null,catalogoIds:l.catalogo_ids??[]}))??(presetLot?[{id:crypto.randomUUID(),title:presetLot.title,description:"",imagePath:presetLot.imagePath,imagePaths:presetLot.imagePath?[presetLot.imagePath]:[],startCents:presetLot.startCents,incrementCents:1000,buyNowCents:null,optionCents:null,catalogoIds:presetLot.catalogoId?[presetLot.catalogoId]:[]}]:presetLotTitle?[{id:crypto.randomUUID(),title:presetLotTitle,description:"",imagePath:null,imagePaths:[],startCents:500,incrementCents:1000,buyNowCents:null,optionCents:null,catalogoIds:[]}]:[]));
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[review,setReview]=useState(false);
 const [savingAction,setSavingAction]=useState<"draft"|"publish"|null>(null);
 const [previews,setPreviews]=useState<Record<string,string>>({});const [pickerLot,setPickerLot]=useState<string|null>(null);const urls=useRef<string[]>([]);
 useEffect(()=>()=>{for(const url of urls.current)URL.revokeObjectURL(url);},[]);
 // No celular o seletor abre abaixo dos campos do lote, fora da tela: sem
 // rolar até ele, o toque no botão parece não fazer nada.
 useEffect(()=>{if(!pickerLot)return;const timer=setTimeout(()=>document.getElementById(`sticker-picker-${pickerLot}`)?.scrollIntoView({behavior:"smooth",block:"start"}),50);return ()=>clearTimeout(timer);},[pickerLot]);
 function patch(lotId:string,changes:Partial<ProgramLotInput>){setLots(current=>current.map(l=>{if(l.id!==lotId)return l;const next={...l,...changes};if(modality==="poll"&&("startCents" in changes||"incrementCents" in changes))next.optionCents=pollOptionCents(next.startCents||100,next.incrementCents||100,next.optionCents?.length??POLL_DEFAULT_OPTION_COUNT);
  // Imediato da enquete é a última opção: se estava ligado, acompanha as opções.
  if(modality==="poll"&&l.buyNowCents!==null&&!("buyNowCents" in changes))next.buyNowCents=next.optionCents?.at(-1)??null;
  return next;}));setReview(false);}
 function changeModality(next:ProgramModality){setModality(next);setReview(false);
  if(next==="poll"){if(!endsDate&&date)setEndsDate(local(new Date(Date.parse(date+":00-03:00")+86400000).toISOString()));
   setLots(v=>v.map(l=>l.optionCents?{...l,buyNowCents:null}:{...l,incrementCents:POLL_DEFAULT_INCREMENT_CENTS,optionCents:pollOptionCents(l.startCents||100,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT),buyNowCents:null}));}
  else setLots(v=>v.map(l=>({...l,optionCents:null})));}
 async function persist(publish:boolean,items=lots){
  if(!date)throw new Error("Informe a data e o horário.");
  if(modality==="poll"&&!endsDate)throw new Error("Informe o encerramento da enquete.");
  const normalized=items.map(l=>modality==="poll"?{...l,incrementCents:l.optionCents?l.incrementCents:POLL_DEFAULT_INCREMENT_CENTS,optionCents:l.optionCents??pollOptionCents(l.startCents||100,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT),buyNowCents:l.buyNowCents!==null&&l.optionCents&&l.buyNowCents===l.optionCents.at(-1)?l.buyNowCents:null}:{...l,optionCents:null});
  const result=await saveAuctionProgram({id,revision,title,startsAt:new Date(date+":00-03:00").toISOString(),modality,endsAt:modality==="poll"?new Date(endsDate+":00-03:00").toISOString():null,lots:normalized,publish});
  if(!result.ok)throw new Error(result.error);setRevision(result.data.revision);return result.data;
 }
 async function save(publish:boolean){setBusy(true);setSavingAction(publish?"publish":"draft");setError("");setNotice("");try{await persist(publish);if(publish)router.push(`/admin/programacao/${id}`);else{setNotice("Rascunho salvo. Ainda não foi enviado ao agente.");router.refresh();}}catch(e){setError(e instanceof Error?e.message:"Não foi possível salvar.");}finally{setBusy(false);setSavingAction(null);}}
 async function attach(lotId:string,files:Blob|Blob[]){
  const list=Array.isArray(files)?files:[files];setBusy(true);setError("");try{
   const current=lots.find(l=>l.id===lotId);const existing=current?.imagePaths?.length?current.imagePaths:(current?.imagePath?[current.imagePath]:[]);
   if(existing.length+list.length>10)throw new Error("Use até 10 fotos por lote.");
   if(revision===0)await persist(false,[]);
   const paths=[...existing];let total=0;
   for(const file of list){
    const compressed=await photo(file);total+=compressed.size;
    const response=await fetch(`/api/admin/auction-programs?id=${id}`,{method:"POST",body:compressed});
    const body=await response.json();if(!response.ok)throw new Error(body.error??"Não foi possível salvar a foto.");
    if(!paths.includes(body.path))paths.push(body.path);
    const preview=URL.createObjectURL(compressed);urls.current.push(preview);setPreviews(v=>({...v,[body.path]:preview}));
   }
   patch(lotId,{imagePath:paths[0]??null,imagePaths:paths});
   setNotice(`${list.length} foto(s) anexada(s) (${Math.round(total/1024)} KB). Salve o rascunho ou revise para agendar.`);
  }catch(e){setError(e instanceof Error?e.message:"Falha ao anexar foto.");}finally{setBusy(false);}
 }
 function pastePhoto(lotId:string,event:React.ClipboardEvent){
  const files=[...event.clipboardData.items].filter(i=>i.kind==="file"&&i.type.startsWith("image/")).map(i=>i.getAsFile()).filter((f):f is File=>Boolean(f));
  const list=files.length?files:[...event.clipboardData.files].filter(f=>f.type.startsWith("image/"));
  if(!list.length){setError("A área de transferência não tem imagem. Copie a foto e cole com Ctrl+V aqui.");return;}
  event.preventDefault();void attach(lotId,list);
 }
 function removePhoto(lotId:string,path:string){const lot=lots.find(l=>l.id===lotId);const paths=(lot?.imagePaths?.length?lot.imagePaths:(lot?.imagePath?[lot.imagePath]:[])).filter(p=>p!==path);patch(lotId,{imagePath:paths[0]??null,imagePaths:paths});}
 function move(index:number,offset:number){setLots(v=>{const next=[...v];[next[index],next[index+offset]]=[next[index+offset],next[index]];return next;});setReview(false);}
 return <main className="mx-auto grid w-full max-w-5xl gap-6 p-4 md:p-6">
  <header><Link href="/admin/programacao" className="text-sm text-muted-foreground underline">← Programação</Link><p className="mt-5 text-xs font-semibold uppercase tracking-widest text-ouro-ink">Leilão / preparação</p><h1 className="mt-2 text-3xl font-semibold">{initial?"Editar rascunho":"Novo leilão"}</h1><p className="mt-2 text-sm text-muted-foreground">Monte a sequência. O agente conduz a disputa e registra os arremates.</p></header>
  <fieldset disabled={busy} className="grid min-w-0 gap-6">
   <section className="grid gap-4 rounded-xl border bg-card p-5 md:grid-cols-2"><label className="grid gap-2 text-sm font-medium">Nome do leilão<Input value={title} maxLength={160} onChange={e=>{setTitle(e.target.value);setReview(false);}}/></label><label className="grid gap-2 text-sm font-medium">Início — horário de São Paulo<Input type="datetime-local" value={date} onChange={e=>{setDate(e.target.value);setReview(false);}}/></label><label className="grid gap-2 text-sm font-medium">Modalidade<select aria-label="Modalidade" className="h-9 rounded-md border bg-background px-3 text-sm font-normal" value={modality} onChange={e=>changeModality(e.target.value as ProgramModality)}><option value="text">Texto — 3 min por lote</option><option value="poll">Enquete — votos até o encerramento</option></select></label>{modality==="poll"&&<label className="grid gap-2 text-sm font-medium">Encerramento da enquete — horário de São Paulo<Input type="datetime-local" value={endsDate} onChange={e=>{setEndsDate(e.target.value);setReview(false);}}/></label>}<p className="text-sm text-muted-foreground md:col-span-2">{modality==="poll"?"Enquete aberta do início ao encerramento (máximo de 7 dias).":"3 minutos por lote, com a prorrogação configurada."}</p></section>
   <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">Sequência dos lotes <span className="text-muted-foreground">{String(lots.length).padStart(2,"0")}</span></h2><Button variant="outline" disabled={lots.length>=200} onClick={()=>{setLots(v=>[...v,{id:crypto.randomUUID(),title:"",description:"",imagePath:null,imagePaths:[],startCents:500,incrementCents:modality==="poll"?POLL_DEFAULT_INCREMENT_CENTS:Math.round(defaultIncrement*100),buyNowCents:null,optionCents:modality==="poll"?pollOptionCents(500,POLL_DEFAULT_INCREMENT_CENTS,POLL_DEFAULT_OPTION_COUNT):null,catalogoIds:[]}]);setReview(false);}}><Plus className="size-4"/>Adicionar lote</Button></div>
   {!lots.length&&<section className="grid justify-items-center gap-3 rounded-xl border border-dashed px-5 py-12 text-center"><ImagePlus className="size-9 text-muted-foreground"/><h3 className="font-semibold">Sua fila começa aqui</h3><p className="max-w-sm text-sm text-muted-foreground">Adicione o primeiro lote com foto, valores e lance imediato, se quiser encerrar antecipadamente.</p></section>}
   {lots.map((l,i)=><section key={l.id} className="overflow-hidden rounded-xl border bg-card"><div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/30 px-5 py-3"><h3 className="font-semibold">Lote {String(i+1).padStart(2,"0")}</h3><div className="flex gap-1"><Button size="icon" variant="ghost" aria-label={`Mover lote ${i+1} para cima`} disabled={i===0} onClick={()=>move(i,-1)}><ArrowUp className="size-4"/></Button><Button size="icon" variant="ghost" aria-label={`Mover lote ${i+1} para baixo`} disabled={i===lots.length-1} onClick={()=>move(i,1)}><ArrowDown className="size-4"/></Button><Button size="icon" variant="ghost" aria-label={`Remover lote ${i+1}`} onClick={()=>{setLots(v=>v.filter(x=>x.id!==l.id));setReview(false);}}><Trash2 className="size-4"/></Button></div></div>
    <div className="grid gap-5 p-5 md:grid-cols-[220px_1fr]"><div tabIndex={0} role="button" aria-label={`Fotos do lote ${i+1}: clique e cole com Ctrl+V ou anexe arquivos`} onPaste={e=>pastePhoto(l.id,e)} className="grid content-start gap-3 rounded-lg border border-dashed p-2 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/30">{(l.imagePaths?.length?l.imagePaths:(l.imagePath?[l.imagePath]:[])).length?<div className="grid grid-cols-2 gap-2">{(l.imagePaths?.length?l.imagePaths:[l.imagePath!]).map((path,index)=><div key={path} className="relative"><Image unoptimized width={200} height={240} src={previews[path]||lotImageUrl(path)!} alt={`Foto ${index+1} do lote ${i+1}`} className="h-28 w-full rounded-lg bg-muted object-contain"/><span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">{index+1}</span><Button type="button" size="icon" variant="destructive" className="absolute right-1 top-1 size-7" aria-label={`Remover foto ${index+1} do lote ${i+1}`} onClick={()=>removePhoto(l.id,path)}><Trash2 className="size-3.5"/></Button></div>)}</div>:<div className="grid h-48 place-items-center rounded-lg bg-muted text-sm text-muted-foreground">Foto obrigatória</div>}<label className="grid gap-2 text-sm font-medium">Anexar fotos (até 10)<input type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif" className="w-full text-xs file:mr-2 file:rounded file:border-0 file:px-2 file:py-2" onChange={e=>{const files=[...e.target.files??[]];if(files.length)void attach(l.id,files);e.target.value="";}}/></label><p className="flex items-center gap-1 text-xs text-muted-foreground"><ClipboardPaste className="size-3.5"/>Ou clique aqui e cole com <kbd className="rounded border bg-muted px-1 font-sans">Ctrl</kbd>+<kbd className="rounded border bg-muted px-1 font-sans">V</kbd>. O robô envia todas, na ordem.</p><Button type="button" variant="outline" className="h-11 w-full" aria-expanded={pickerLot===l.id} aria-controls={`sticker-picker-${l.id}`} onClick={()=>setPickerLot(pickerLot===l.id?null:l.id)}><Sparkles className="size-4"/>{pickerLot===l.id?"Fechar figurinhas":"Montar com figurinhas"}</Button></div>
    <div className="grid gap-4"><label className="grid gap-2 text-sm font-medium">Título<Input value={l.title} maxLength={160} onChange={e=>patch(l.id,{title:e.target.value})}/></label><label className="grid gap-2 text-sm font-medium">Descrição<Textarea value={l.description} maxLength={1200} onChange={e=>patch(l.id,{description:e.target.value})}/></label><div className="grid gap-4 sm:grid-cols-3"><label className="grid gap-2 text-sm font-medium">Inicial (R$)<Input type="number" min="1" step="1" value={l.startCents/100||""} onChange={e=>patch(l.id,{startCents:Number(e.target.value)*100})}/></label><label className="grid gap-2 text-sm font-medium">Incremento (R$)<Input type="number" min="1" step="1" value={l.incrementCents/100||""} onChange={e=>patch(l.id,{incrementCents:Number(e.target.value)*100})}/></label>{modality==="poll"?<div className="grid content-start gap-2"><label className="grid gap-2 text-sm font-medium">Opções na enquete<Input type="number" min="2" max="12" step="1" value={l.optionCents?.length??POLL_DEFAULT_OPTION_COUNT} onChange={e=>patch(l.id,{optionCents:pollOptionCents(l.startCents||100,l.incrementCents||100,Number(e.target.value)||POLL_DEFAULT_OPTION_COUNT)})}/></label><label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={l.buyNowCents!==null} onChange={e=>patch(l.id,{buyNowCents:e.target.checked?(l.optionCents?.at(-1)??null):null})}/><span className="flex items-center gap-1"><Zap className="size-4"/>Imediato na última opção{l.optionCents?.length?` (${formatBRL(l.optionCents.at(-1)!/100)})`:""}</span></label></div>:<label className="grid gap-2 text-sm font-medium"><span className="flex items-center gap-1"><Zap className="size-4"/>Imediato (R$)</span><Input type="number" min="1" step="1" placeholder="Desativado" value={l.buyNowCents===null?"":l.buyNowCents/100} onChange={e=>patch(l.id,{buyNowCents:e.target.value===""?null:Number(e.target.value)*100})}/></label>}</div><p className="text-xs text-muted-foreground">{modality==="poll"?`Opções geradas do inicial + incremento: ${(l.optionCents??[]).map(v=>formatBRL(v/100)).join(" · ")}${l.buyNowCents?` · voto no imediato (${formatBRL(l.buyNowCents/100)}) encerra o lote na hora`:""}`:`O imediato encerra pelo preço fixo e libera o próximo lote. Incremento padrão das Configurações: ${formatBRL(defaultIncrement)}.`}</p></div></div>
    {pickerLot===l.id&&<div id={`sticker-picker-${l.id}`} className="min-w-0 scroll-mt-24 border-t p-3 sm:p-5"><LotStickerPicker onClose={()=>setPickerLot(null)} onUse={(image,suggestedTitle)=>{setPickerLot(null);if(!l.title.trim()&&suggestedTitle)patch(l.id,{title:suggestedTitle});void attach(l.id,image);}} onUseCatalogItem={item=>{setPickerLot(null);const paths=[...new Set([...(l.imagePaths?.length?l.imagePaths:(l.imagePath?[l.imagePath]:[])),...(item.imagePath?[item.imagePath]:[])])].slice(0,10);patch(l.id,{catalogoIds:[...new Set([...(l.catalogoIds??[]),...(item.id?[item.id]:[])])],title:l.title.trim()?l.title:item.title,imagePath:paths[0]??null,imagePaths:paths,...(item.startCents?{startCents:item.startCents,optionCents:modality==="poll"?pollOptionCents(item.startCents,l.incrementCents,POLL_DEFAULT_OPTION_COUNT):null}:{})});setNotice(`Item ${item.codigo} aplicado ao lote ${i+1} com a foto do catálogo.`);}}/></div>}
   </section>)}
   {review&&<section className="grid gap-3 rounded-xl border border-amber-500/40 bg-amber-50/50 p-5 dark:bg-amber-950/20"><h2 className="font-semibold">Confira antes de agendar</h2><p className="text-sm">{title} · {date.replace("T"," às ")}{modality==="poll"?` · Enquete até ${endsDate.replace("T"," às ")}`:" · Texto, 3 min por lote"}</p><ol className="grid gap-2 text-sm">{lots.map((l,i)=><li key={l.id}>{String(i+1).padStart(2,"0")}. {l.title||"Sem título"} · inicial {formatBRL(l.startCents/100)} · incremento {formatBRL(l.incrementCents/100)}{modality==="poll"?` · opções ${(l.optionCents??[]).map(v=>formatBRL(v/100)).join(", ")}${l.buyNowCents?` · imediato ${formatBRL(l.buyNowCents/100)}`:""}`:l.buyNowCents?` · imediato ${formatBRL(l.buyNowCents/100)}`:""}</li>)}</ol><p className="text-sm">Após a confirmação de recebimento do agente, os lotes ficam bloqueados para edição.</p><ProgressButton className="w-fit" pending={savingAction==="publish"} pendingLabel="Agendando e enviando ao agente…" onClick={()=>void save(true)}>Confirmar e enviar ao agente</ProgressButton></section>}
   <footer className="flex flex-wrap gap-3 border-t pt-5"><ProgressButton variant="outline" pending={savingAction==="draft"} pendingLabel="Salvando rascunho…" onClick={()=>void save(false)}>Salvar rascunho</ProgressButton><Button disabled={!lots.length} onClick={()=>{setReview(true);setError("");}}>Revisar e agendar</Button></footer>
  </fieldset>
  {busy&&<p role="status" className="text-sm">Salvando dados e preparando foto…</p>}{error&&<p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}{notice&&<p role="status" className="text-sm text-muted-foreground">{notice}</p>}
 </main>;
}
