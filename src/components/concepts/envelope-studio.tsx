"use client";

import Image from "next/image";
import { useEnvelopeSound } from "@/components/client/envelope-sound-preference";
import { envelopePackArtworkHasPrintedName, envelopePackImage } from "@/lib/envelope-pack-image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, Layers3, Package, RotateCcw, ShieldCheck, Hand, Volume2, VolumeX, X } from "lucide-react";
import { envelopeRewardImage } from "@/lib/envelope-reward-image";
import { playEnvelopeSound, prepareEnvelopeSound } from "../client/envelope-sound";
import {PackRoom} from "../client/pack-room";
import {PackProgress} from "../client/pack-progress";
import {DiscoveryBadge} from "../client/envelope-discovery";
import "./envelope-studio.css";

const styles = {
  assetGrid: "envelope-assetGrid",
  assetPack: "envelope-assetPack",
  assetSection: "envelope-assetSection",
  backCrest: "envelope-backCrest",
  brand: "envelope-brand",
  cardBack: "envelope-cardBack",
  cardFront: "envelope-cardFront",
  cardPhoto: "envelope-cardPhoto",
  cardSpinner: "envelope-cardSpinner",
  caution: "envelope-caution",
  close: "envelope-close",
  collection: "envelope-collection",
  collectionItem: "envelope-collectionItem",
  controls: "envelope-controls",
  delivery: "envelope-delivery",
  dot: "envelope-dot",
  experience: "envelope-experience",
  experienceTop: "envelope-experienceTop",
  eyebrow: "envelope-eyebrow",
  foilSheen: "envelope-foilSheen",
  footer: "envelope-footer",
  halo: "envelope-halo",
  header: "envelope-header",
  headerTag: "envelope-headerTag",
  intro: "envelope-intro",
  layout: "envelope-layout",
  note: "envelope-note",
  notes: "envelope-notes",
  notice: "envelope-notice",
  pack: "envelope-pack",
  packArtwork: "envelope-packArtwork",
  packBody: "envelope-packBody",
  packSeal: "envelope-packSeal",
  primary: "envelope-primary",
  rarity: "envelope-rarity",
  replay: "envelope-replay",
  resultButtons: "envelope-resultButtons",
  revealCard: "envelope-revealCard",
  rings: "envelope-rings",
  secondary: "envelope-secondary",
  simple: "envelope-simple",
  sparkleOne: "envelope-sparkleOne",
  sparkleThree: "envelope-sparkleThree",
  sparkleTwo: "envelope-sparkleTwo",
  stage: "envelope-stage",
  stageCaption: "envelope-stageCaption",
  status: "envelope-status",
  steps: "envelope-steps",
  studio: "envelope-studio",
  tabs: "envelope-tabs",
} as const;

const categories = [
  { id: "classic", name: "Clássico", subtitle: "A essência da coleção", edition: "EDIÇÃO CLÁSSICA", mark: "01" },
  { id: "selection", name: "Seleção", subtitle: "Uma seleção especial", edition: "EDIÇÃO SELEÇÃO", mark: "02" },
  { id: "elite", name: "Elite", subtitle: "O detalhe faz a diferença", edition: "EDIÇÃO ELITE", mark: "03" },
] as const;
type Phase = "closed" | "opening" | "revealed";

export function EnvelopeCardBack({cardBackImage}:{cardBackImage:string}){
  return <div className={styles.cardBack}><Image loading="eager" src={cardBackImage} alt="" fill sizes="230px" unoptimized />{cardBackImage === "/envelopes/card-back-v1.webp" && <><Image className={styles.backCrest} src="/brand/crest-v2.webp" width={92} height={106} alt="" unoptimized /><span>OS CARAS DAS LEGENDS</span></>}</div>;
}

export function EnvelopeStudio({ batchSize, editionId, available, onCommit, embedded = false, packCount = 1, onOpenNext, nextPackName, onBatchOpen, onReveal, onViewAlbum, onCollection, onExit, reward, packName, packImage = "/envelopes/envelope-master-v1.webp", cardBackImage = "/envelopes/card-back-v1.webp" }: { batchSize?:import("react").ReactNode; editionId?:string|null; available?:number; onCommit?:()=>Promise<string>; embedded?: boolean; packCount?: number; onOpenNext?: () => void; nextPackName?: string; onBatchOpen?: (sound: boolean, motion:boolean) => Promise<void>; packName?: string; packImage?: string; cardBackImage?: string; reward?: import("@/lib/envelope-album").PackResult; onReveal?: () => void; onViewAlbum?: () => void; onCollection?: () => void; onExit?: () => void }) {
  const [failedPhoto,failPhoto]=useState(false);
  const [zoom,zoomCard]=useState(false);
  const actualRarity=useRef("");
  const controls=useRef<HTMLDivElement>(null);
  const Root = embedded ? "section" : "main";
  const [category, setCategory] = useState(0);
  const [phase, setPhase] = useState<Phase>("closed");
  const [step,setStep]=useState<"unseal"|"back"|"turn">("unseal");
  const [animate]=useState(()=>{
    try{return localStorage.getItem("ocdl:pack-motion")==="full";}catch{return false;}
  });
  const [preferLess,setPreferLess]=useState(false);
  useEffect(()=>{
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync=()=>setPreferLess(media.matches);
    sync();
    media.addEventListener("change",sync);
    return ()=>media.removeEventListener("change",sync);
  },[]);
  const waiting=phase==="opening"&&step==="back";
  const turning=useRef(false);
  const [loading, setLoading] = useState(false);
  const [imageError, setImageError] = useState("");
  const [sound, setSound] = useEnvelopeSound();
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const [back, setBack] = useState(false);
  const cardDrag = useRef<{ id: number; x: number; y: number } | null>(null);
  const collection = useRef<HTMLDialogElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opening = useRef(false);
  const notified = useRef(false);
  const pointer = useRef<number | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const edition = categories[category];
  useEffect(() => () => { opening.current = false; if (timer.current) clearTimeout(timer.current); void audio.current?.close(); }, []);
  useEffect(()=>{
    if(phase==="revealed"&&!controls.current?.contains(document.activeElement))controls.current?.querySelector("button")?.focus({preventScroll:true});
  },[phase]);
  useEffect(()=>{
    if(sound)prepareEnvelopeSound();
    else{void audio.current?.close().catch(()=>{});audio.current=null;}
  },[sound]);
  const medalPlayed=useRef(false);
  useEffect(()=>{
    const progress=reward?.progress;
    if(phase!=="revealed"||!progress?.total||progress.owned!==progress.total||reward?.discovery!=="new"||medalPlayed.current)return;
    medalPlayed.current=true;
    if(sound&&audio.current)playEnvelopeSound(audio.current,"medalha");
  },[phase,reward,sound]);
  function chime(effect: string) {
    if (!sound) return;
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
      playEnvelopeSound(audio.current, effect);
    } catch { /* O áudio é opcional. */ }
  }
  const [skipped,setSkipped]=useState(false);
  const [canSkip, setCanSkip] = useState(false);
  useEffect(() => {
    // O botão de pular ocupa o mesmo espaço de Abrir. Ignore toques seguidos
    // inclusive quando a confirmação do servidor demora para chegar.
    if (phase !== "opening" || step !== "unseal" || onBatchOpen) return;
    const unlockSkip = setTimeout(() => setCanSkip(true), 1000);
    return () => clearTimeout(unlockSkip);
  }, [phase, step, onBatchOpen]);
  function turnCard(){
    if(!opening.current||notified.current||turning.current)return;
    if(timer.current)clearTimeout(timer.current);
    turning.current=true;
    setStep("turn");
    // Fallback only for browsers that suppress animation events.
    timer.current=setTimeout(finish,4500);
  }
  function finish(skip=false) {
    if (timer.current) clearTimeout(timer.current);
    if (!opening.current || notified.current) return;
    notified.current = true;
    setSkipped(skip);
    setPhase("revealed");
    if(audio.current)playEnvelopeSound(audio.current,actualRarity.current || reward?.rarity || "Dourada");
    onReveal?.();
  }
  async function openEnvelope() {
    if (opening.current) return;
    setCanSkip(false);
    opening.current = true;
    if (onBatchOpen) {
      setPhase("opening");
      try { await onBatchOpen(sound,animate||!preferLess); }
      finally { opening.current = false; }
      return;
    }
    chime("lacre");
    setLoading(true);
    setImageError("");
    try {
      if(onCommit)actualRarity.current=await onCommit();
    } catch {
      opening.current=false;
      setLoading(false);
      setImageError("Abertura sem confirmação. Retome este pacote para recuperar o mesmo resultado ou confira sua coleção.");
      return;
    }
    if (!opening.current) return;
    setLoading(false);
    setPhase("opening");
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    timer.current=embedded
      ?setTimeout(()=>{
        setStep("back");
        timer.current=setTimeout(turnCard,1600);
      },3000)
      :setTimeout(finish,reduced?0:2900);
  }
  function reset(index = category) {
    if (timer.current) clearTimeout(timer.current);
    opening.current = false; notified.current = false; turning.current=false; setStep("unseal");setSkipped(false); setPhase("closed"); setCategory(index); collection.current?.close();
    setTilt({ x: 0, y: 0 }); setBack(false); cardDrag.current = null;
  }
  const content = <Root className={`${styles.studio}${embedded ? " envelope-inPanel" : ""}`} data-edition={edition.id} data-phase={phase} data-skip={skipped} data-motion={preferLess&&!animate?"gentle":"full"} data-reveal={embedded&&!onBatchOpen&&phase==="opening"?step:undefined} data-zoom={zoom} data-rarity={phase==="closed"||phase==="opening"&&step==="unseal"?undefined:reward?.rarity}>
    {!embedded && <div className={styles.notice}>ESTÚDIO VISUAL <span>Prévia local · sem compra, sorteio ou movimentação de dados</span></div>}
    {!embedded && <header className={styles.header}>
      <div className={styles.brand}><Image src="/brand/crest-v2.webp" width={48} height={56} alt="Brasão Os Caras das Legends" unoptimized /><span>OS CARAS<br />DAS LEGENDS</span></div>
      <Link className={styles.headerTag} href="/conceitos/envelopes/catalogo"><span /> VER CATÁLOGO →</Link>
    </header>}
    <div className={styles.layout}>
      {!embedded && <section className={styles.intro}>
        <span className={styles.eyebrow}>ABRA. DESCUBRA. COLECIONE.</span>
        <h1>Sua próxima<br /> história começa<br /> num <em>envelope.</em></h1>
        <p>O ritual de abrir um pacotinho, com a identidade dos Caras. Textura, lacre e uma nova peça para a sua coleção.</p>
        <ol className={styles.steps}><li><span>01</span><div><strong>Escolha</strong><small>Encontre o seu envelope.</small></div></li><li><span>02</span><div><strong>Revele</strong><small>Rompa o lacre e descubra a figurinha.</small></div></li><li><span>03</span><div><strong>Colecione</strong><small>Tudo fica junto no seu painel.</small></div></li></ol>
        <div className={styles.caution}><ShieldCheck size={18} /><p>Esta prévia sempre revela a mesma figurinha de exemplo. Preços, catálogo e probabilidades ainda serão definidos.</p></div>
      </section>}
      <section className={styles.experience} aria-label={embedded ? "Abertura dos pacotinhos" : "Demonstração da abertura do envelope"}>
        <div className={styles.experienceTop}><span><span className={styles.dot} />{phase === "revealed" ? "REVELAÇÃO CONCLUÍDA" : embedded ? "SEUS PACOTINHOS" : "EXPERIMENTE A ABERTURA"}</span><button type="button" onClick={() => setSound(!sound)} aria-label={sound ? "Desligar som" : "Ligar som"} aria-pressed={sound}>{sound ? <Volume2 size={17} /> : <VolumeX size={17} />}</button></div>
        {!onReveal && !onCommit && !onBatchOpen && <div className={styles.tabs} role="group" aria-label="Variação visual do envelope">{categories.map((item, index) => <button type="button" key={item.id} aria-pressed={category === index} disabled={phase === "opening"} onClick={() => reset(index)}>{item.name}</button>)}</div>}
        <div className={styles.stage}>
          {onBatchOpen && phase === "opening" && <div className="envelope-batch-cards" aria-hidden="true">
            {[0, 1, 2].slice(0, packCount).map(i => <Image key={i} src={cardBackImage} alt="" width={150} height={200} unoptimized
              style={{animationDelay: `${.68 + i * .105}s`, rotate: `${(i - 1) * 7}deg`}} />)}
          </div>}
          <div className={styles.halo} aria-hidden="true" />
          <div className={styles.rings} aria-hidden="true" />
          {!onBatchOpen && (!embedded || reward) && <div className={styles.revealCard} aria-hidden={phase!=="revealed"} data-side={back ? "back" : "front"}>
            <div className="envelope-cardInspect" role="button" tabIndex={phase === "revealed" ? 0 : -1} aria-label={`Carta ${back ? "verso" : "frente"}. Arraste para inclinar; use as setas para mudar o ângulo e Enter para virar.`}
              style={{ transform: `rotateX(${tilt.x}deg) rotateY(${tilt.y}deg)` }}
              onPointerDown={event => { if (phase !== "revealed") return; cardDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
              onPointerMove={event => { const drag = cardDrag.current; if (!drag || drag.id !== event.pointerId) return; const clamp = (value: number) => Math.max(-26, Math.min(26, value)); setTilt({ x: clamp((drag.y - event.clientY) * .25), y: clamp((event.clientX - drag.x) * .25) }); }}
              onPointerUp={event => {
                const drag=cardDrag.current;
                if(drag&&embedded&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)zoomCard(!zoom);
                cardDrag.current = null; setTilt({ x: 0, y: 0 }); }} onPointerCancel={() => { cardDrag.current = null; setTilt({ x: 0, y: 0 }); }}
              onKeyDown={event => {
                if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape"].includes(event.key)) event.preventDefault(); if (event.key === "Enter" || event.key === " ") setBack(value => !value); if (event.key === "Escape") setTilt({ x: 0, y: 0 }); if (event.key.startsWith("Arrow")) setTilt(value => ({ x: Math.max(-26, Math.min(26, value.x + (event.key === "ArrowUp" ? 6 : event.key === "ArrowDown" ? -6 : 0))), y: Math.max(-26, Math.min(26, value.y + (event.key === "ArrowRight" ? 6 : event.key === "ArrowLeft" ? -6 : 0))) })); }}>
            <div className={styles.cardSpinner} onAnimationEnd={event=>{
              if(event.target===event.currentTarget && event.animationName==="room-turn" && step==="turn")finish();
            }}>
              <EnvelopeCardBack cardBackImage={cardBackImage}/>
              <div className={styles.cardFront} aria-hidden={embedded&&phase!=="revealed"}><div className={styles.rarity}>{reward?.rarity ?? "OURO"}{!reward&&" · EXEMPLO VISUAL"}</div><div className={styles.cardPhoto}>{failedPhoto?<span role="status">Imagem indisponível · resultado salvo</span>:<Image loading="eager" onError={()=>failPhoto(true)} src={reward ? envelopeRewardImage(reward.player, reward.rarity) : "/landing/arremates/messi-ouro.webp"} alt={reward ? reward.player + " " + reward.rarity : "Foto de referência: figurinha Messi Ouro"} fill sizes="230px" unoptimized />}</div><strong>{reward?.player ?? "Lionel Messi"}</strong><small>{reward ? packName : "Foto real do nosso acervo"}</small></div>
            </div>
            <span className="envelope-cardReflection" aria-hidden="true" style={{ background: `radial-gradient(ellipse at ${50 + tilt.y * 1.5}% ${35 + tilt.x * 1.5}%, #fff6, transparent 65%)` }} />
            </div>
          </div>}
          <button type="button" className={styles.pack} disabled={phase !== "closed" || loading} aria-label={packCount > 1 ? "Abrir pacotinhos" : "Abrir pacotinho"} onClick={() => openEnvelope()}
            onPointerDown={event => { pointer.current = event.clientX; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerMove={e=>{
              const rect=e.currentTarget.getBoundingClientRect();
              e.currentTarget.style.setProperty("--shine",100*(e.clientX-rect.left)/rect.width+"%");
              if(pointer.current!==null)e.currentTarget.style.setProperty("--pull",Math.min(1,Math.abs(e.clientX-pointer.current)/45)+"");
            }}
            onPointerUp={event => { if (pointer.current !== null && Math.abs(event.clientX - pointer.current) > 45) openEnvelope(); pointer.current = null; event.currentTarget.style.removeProperty("--pull"); }} onPointerCancel={event => { pointer.current = null; event.currentTarget.style.removeProperty("--pull"); }}>
            {packCount > 1 && <span className="envelope-packQueue" aria-hidden="true">
              {Array.from({length: Math.min(packCount - 1, 5)}, (_, i) => {
                const depth = (i + 1) / 5;
                return <span key={i} className="envelope-queue-unit" style={{ zIndex: -i, transform: `translateY(${-depth * 12}%) scale(${1 - depth * .24})` }}>
                  <Image src={envelopePackImage(packImage)} alt="" fill sizes="240px" unoptimized style={{animationDelay: `${depth * .45}s`}} />
                  {phase === "opening" && <Image className="envelope-queue-seal" src={envelopePackImage(packImage)} alt="" fill sizes="240px" unoptimized style={{animationDelay: `${depth * .45}s`}} />}
                </span>;
              })}
            </span>}
            {embedded&&phase==="opening"&&<span className="room-fragments" aria-hidden>{Array.from({length:9},(_,i)=><i key={i} style={{left:(i*10+10)+"%",rotate:(i*41)+"deg",animationDelay:(i%3)*.06+"s"}}/>)}</span>}
            <span className={styles.packBody}><Image loading="eager" src={envelopePackImage(packImage)} alt="" fill sizes="270px" unoptimized /><span className={styles.foilSheen} />{!envelopePackArtworkHasPrintedName(packImage) && <span className={styles.packArtwork}><small>{packName ? "PACOTINHO " + packName.toUpperCase() : edition.edition}</small><Image src="/brand/crest-v2.webp" width={110} height={128} alt="" unoptimized /><strong>{packName ? packName.toUpperCase() : <>ENVELOPES<br />DOS CARAS</>}</strong><span>COLECIONE GRANDES HISTÓRIAS</span><i>{edition.mark} / LEGENDS</i></span>}</span>
            <span className={styles.packSeal}><Image loading="eager" src={envelopePackImage(packImage)} alt="" fill sizes="270px" unoptimized /><span>PUXE PARA ABRIR <ArrowRight size={12} /></span></span>
          </button>
          <p className={styles.stageCaption}>{phase === "closed" ? edition.subtitle : phase === "opening" ? "Uma nova história está se revelando…" : "Uma nova peça para a sua coleção."}</p>
        </div>
        <div ref={controls} className={styles.controls}>
          {embedded&&phase==="closed"&&(batchSize??<p className="room-count">{onBatchOpen?"Abrir todos · "+packCount+" pacotinhos":available?available+(available===1?" disponível":" disponíveis"):""}</p>)}
          <div className={styles.status} hidden={embedded&&phase==="revealed"} role="status" aria-live="polite">{phase === "revealed" ? <><Check size={16} /> {reward ? `${reward.player} · ${reward.rarity}` : "Messi Ouro · resultado fixo de demonstração"}</> : phase==="closed"?<><Hand size={16} aria-hidden/>Deslize o lacre ou toque no pacote</>:waiting?"Sua figurinha está pronta para virar":step==="turn"?"Revelando a figurinha…":onBatchOpen?"Abrindo os pacotinhos…":"Abrindo o pacotinho…"}</div>
          {phase === "closed" && <button type="button" disabled={loading} className={styles.primary} onClick={() => openEnvelope()}>{loading ? "Confirmando abertura…" : imageError ? "Retomar abertura" : packCount > 1 ? "Abrir "+packCount+" pacotinhos" : "Abrir pacotinho"} <ArrowRight size={18} /></button>}
          {phase==="revealed" && reward && <>
            <h3 className="room-player" role="status">{reward.player}</h3>
            <div className="room-tools">
              {reward.discovery&&<DiscoveryBadge collectionOnly={reward.edition==="ano-novo"} status={reward.discovery}/>}
              <button onClick={()=>setBack(!back)}>Ver {back?"frente":"verso"}</button>
              <button onClick={()=>zoomCard(!zoom)}>{zoom?"Reduzir":"Ampliar"}</button>
            </div>
            {reward.gift?<p className="room-progress">Brinde · Não conta para a coleção nem para a medalha.</p>:<PackProgress name={packName??""} result={reward} fresh={reward.discovery==="new"?1:0}
              duplicate={reward.discovery==="duplicate"} onViewAlbum={onViewAlbum}/>}
          </>}
          {imageError && <p role="alert">{imageError}</p>}
          {phase === "opening" && !onBatchOpen && step==="unseal" && <button type="button" className={styles.secondary} disabled={!canSkip} onClick={()=>finish(true)}>Pular animação <ChevronRight size={18} /></button>}
          {phase === "revealed" && <div className={styles.resultButtons}>{onOpenNext && <button type="button" className={styles.primary} onClick={onOpenNext}>
            Próximo pacote{nextPackName ? ` · ${nextPackName}` : ""} <ArrowRight size={17} /></button>}<button type="button" className={onOpenNext?styles.secondary:styles.primary} onClick={() => onCollection ? onCollection() : collection.current?.showModal()}>{onCollection ? "Ver minha coleção" : "Ver coleção de exemplo"} <Layers3 size={17} /></button>{!embedded&&<button type="button" className={styles.replay} onClick={() => onExit ? onExit() : reset()}><RotateCcw size={16} /> {onExit ? "Voltar aos meus envelopes" : "Abrir novamente"}</button>}</div>}
          {!embedded && phase === "revealed" && <div className="envelope-inspectControls"><p>Arraste a carta para explorar os reflexos e o ângulo.</p><button type="button" className={styles.secondary} onClick={() => { setBack(value => !value); setTilt({ x: 0, y: 0 }); }}>Ver {back ? "frente" : "verso"} <RotateCcw size={16} /></button></div>}
        </div>
      </section>
      {!embedded && <aside className={styles.notes}>
        <span className={styles.eyebrow}>UM OBJETO, VÁRIAS CAMADAS</span><h2>Feito para<br />parecer real.</h2>
        <div className={styles.note}><span>01</span><h3>Material</h3><p>Preto texturizado, reflexos de metal e acabamento dourado.</p></div>
        <div className={styles.note}><span>02</span><h3>Lacre destacável</h3><p>Uma peça independente, que se solta antes da abertura.</p></div>
        <div className={styles.note}><span>03</span><h3>Revelação em duas faces</h3><p>Primeiro o verso. Depois, a foto real da figurinha.</p></div>
        <div className={styles.delivery}><Package size={22} /><div><strong>Da abertura à sua caixa</strong><p>No produto final, a conquista seguirá para separação e envio pelo painel.</p></div></div>
      </aside>}
    </div>
    {!embedded && <section className={styles.assetSection}><div><span className={styles.eyebrow}>BIBLIOTECA INICIAL</span><h2>As peças da experiência.</h2><p>Um conjunto reutilizável: o brasão original, o envelope em camadas e o verso da carta.</p></div><div className={styles.assetGrid}><div><div className={styles.assetPack}><Image src="/envelopes/envelope-master-v1.webp" fill sizes="120px" alt="Arte-base do envelope" unoptimized /></div><strong>01 · Envelope</strong><small>Corpo + frente + lacre</small></div><div><div className={styles.assetPack}><Image src="/envelopes/card-back-v1.webp" fill sizes="120px" alt="Verso da carta" unoptimized /></div><strong>02 · Verso da carta</strong><small>Fundo transparente</small></div><div><div className={styles.assetPack}><Image src="/brand/crest-v2.webp" fill sizes="120px" alt="Brasão original" unoptimized /></div><strong>03 · Identidade</strong><small>Marca preservada</small></div></div></section>}
    {!embedded && <footer className={styles.footer}>OS CARAS DAS LEGENDS <span>Conceito visual · versão 01 · nenhuma compra é realizada nesta página.</span></footer>}
    {!embedded && <dialog ref={collection} className={styles.collection} aria-label="Coleção de demonstração"><div><button type="button" className={styles.close} onClick={() => collection.current?.close()} aria-label="Fechar coleção"><X /></button><span className={styles.eyebrow}>COLEÇÃO DE EXEMPLO</span><h2>Sua coleção em um só lugar.</h2><div className={styles.collectionItem}><Image src="/landing/arremates/messi-ouro.webp" width={90} height={140} alt="Messi Ouro: exemplo do acervo" unoptimized /><div><strong>Messi Ouro</strong><p>Item ilustrativo · não adicionado à sua conta</p><span><Package size={15} /> Exemplo de acompanhamento do envio</span></div></div><button className={styles.primary} type="button" onClick={() => collection.current?.close()}>Voltar à demonstração</button></div></dialog>}
  </Root>;
  return embedded&&onExit&&!onBatchOpen?
    <PackRoom name={packName??""} edition={editionId} simulation={!!onViewAlbum} busy={loading||(phase==="opening"&&!waiting)} exit={()=>{if(waiting)finish();onExit();}}>
      {content}
    </PackRoom>:content;
}
