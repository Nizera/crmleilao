"use client";

import Image from "next/image";
import { useEnvelopeSound } from "@/components/client/envelope-sound-preference";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, Layers3, Package, RotateCcw, ShieldCheck, Sparkles, Volume2, VolumeX, X } from "lucide-react";
import { envelopeRewardImage } from "@/lib/envelope-reward-image";
import { playEnvelopeSound } from "../client/envelope-sound";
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

export function EnvelopeStudio({ embedded = false, packCount = 1, onOpenNext, nextPackName, nextLoading = false, onBatchOpen, onReveal, onCollection, onExit, reward, packName, packImage = "/envelopes/envelope-master-v1.webp", cardBackImage = "/envelopes/card-back-v1.webp" }: { embedded?: boolean; packCount?: number; onOpenNext?: () => void; nextPackName?: string; nextLoading?: boolean; onBatchOpen?: (sound: boolean) => Promise<void>; packName?: string; packImage?: string; cardBackImage?: string; reward?: { player: string; rarity: string }; onReveal?: () => void; onCollection?: () => void; onExit?: () => void }) {
  const Root = embedded ? "section" : "main";
  const [category, setCategory] = useState(0);
  const [phase, setPhase] = useState<Phase>("closed");
  const [loading, setLoading] = useState(false);
  const [imageError, setImageError] = useState("");
  const [sound, setSound] = useEnvelopeSound();
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const [back, setBack] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const cardDrag = useRef<{ id: number; x: number; y: number } | null>(null);
  const collection = useRef<HTMLDialogElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opening = useRef(false);
  const notified = useRef(false);
  const pointer = useRef<number | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const edition = categories[category];
  useEffect(() => () => { opening.current = false; if (timer.current) clearTimeout(timer.current); void audio.current?.close(); }, []);
  function chime(effect: string) {
    if (!sound) return;
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
      playEnvelopeSound(audio.current, effect);
    } catch { /* O áudio é opcional. */ }
  }
  function finish(fromSkip = false) {
    if (timer.current) clearTimeout(timer.current);
    if (!opening.current || notified.current) return;
    notified.current = true;
    if (fromSkip) setSkipped(true);
    setPhase("revealed");
    chime(reward?.rarity ?? "Dourada");
    onReveal?.();
  }
  async function openEnvelope() {
    if (opening.current) return;
    opening.current = true;
    if (onBatchOpen) {
      setPhase("opening");
      try { await onBatchOpen(sound); }
      finally { opening.current = false; }
      return;
    }
    chime("lacre");
    setLoading(true);
    const source = reward && envelopeRewardImage(reward.player, reward.rarity);
    if (reward && !source) {
      opening.current = false;
      setLoading(false);
      setImageError("Não foi encontrada a imagem desta figurinha. O pacotinho continua disponível.");
      return;
    }
    if (source) {
      const photo = new window.Image();
      photo.src = source;
      let loadTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          photo.decode(),
          new Promise<never>((_, reject) => {
            loadTimeout = setTimeout(() => reject(new Error("image-timeout")), 15000);
          }),
        ]);
      } catch {
        if (!opening.current) return;
        opening.current = false;
        setLoading(false);
        setImageError("Não foi possível carregar a figurinha. Tente abrir novamente.");
        return;
      } finally {
        clearTimeout(loadTimeout);
      }
    }
    if (!opening.current) return;
    setLoading(false);
    setImageError("");
    setSkipped(false);
    setPhase("opening"); timer.current = setTimeout(() => finish(), 2500);
  }
  function reset(index = category) {
    if (timer.current) clearTimeout(timer.current);
    opening.current = false; notified.current = false; setSkipped(false); setPhase("closed"); setCategory(index); collection.current?.close();
    setTilt({ x: 0, y: 0 }); setBack(false); cardDrag.current = null;
  }
  return <Root className={`${styles.studio}${embedded ? " envelope-inPanel" : ""}`} data-edition={edition.id} data-phase={phase} data-skip={skipped} data-motion="full" data-rarity={reward?.rarity}>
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
        {!onReveal && !onBatchOpen && <div className={styles.tabs} role="group" aria-label="Variação visual do envelope">{categories.map((item, index) => <button type="button" key={item.id} aria-pressed={category === index} disabled={phase === "opening"} onClick={() => reset(index)}>{item.name}</button>)}</div>}
        <div className={styles.stage}>
          {onBatchOpen && phase === "opening" && <div className="envelope-batch-cards" aria-hidden="true">
            {[0, 1, 2].slice(0, packCount).map(i => <Image key={i} src={cardBackImage} alt="" width={150} height={200} unoptimized
              style={{animationDelay: `${.68 + i * .105}s`, rotate: `${(i - 1) * 7}deg`}} />)}
          </div>}
          <div className={styles.halo} aria-hidden="true" />
          <div className={styles.rings} aria-hidden="true" />
          {!onBatchOpen && <div className={styles.revealCard} aria-hidden={phase === "closed"} data-side={back ? "back" : "front"}>
            <div className="envelope-cardInspect" role="button" tabIndex={phase === "revealed" ? 0 : -1} aria-label={`Carta ${back ? "verso" : "frente"}. Arraste para inclinar; use as setas para mudar o ângulo e Enter para virar.`}
              style={{ transform: `rotateX(${tilt.x}deg) rotateY(${tilt.y}deg)` }}
              onPointerDown={event => { if (phase !== "revealed") return; cardDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
              onPointerMove={event => { const drag = cardDrag.current; if (!drag || drag.id !== event.pointerId) return; const clamp = (value: number) => Math.max(-26, Math.min(26, value)); setTilt({ x: clamp((drag.y - event.clientY) * .25), y: clamp((event.clientX - drag.x) * .25) }); }}
              onPointerUp={() => { cardDrag.current = null; setTilt({ x: 0, y: 0 }); }} onPointerCancel={() => { cardDrag.current = null; setTilt({ x: 0, y: 0 }); }}
              onKeyDown={event => { if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape"].includes(event.key)) event.preventDefault(); if (event.key === "Enter" || event.key === " ") setBack(value => !value); if (event.key === "Escape") setTilt({ x: 0, y: 0 }); if (event.key.startsWith("Arrow")) setTilt(value => ({ x: Math.max(-26, Math.min(26, value.x + (event.key === "ArrowUp" ? 6 : event.key === "ArrowDown" ? -6 : 0))), y: Math.max(-26, Math.min(26, value.y + (event.key === "ArrowRight" ? 6 : event.key === "ArrowLeft" ? -6 : 0))) })); }}>
            <div className={styles.cardSpinner}>
              <div className={styles.cardBack}><Image src={cardBackImage} alt="" fill sizes="230px" unoptimized />{cardBackImage === "/envelopes/card-back-v1.webp" && <><Image className={styles.backCrest} src="/brand/crest-v2.webp" width={92} height={106} alt="" unoptimized /><span>OS CARAS DAS LEGENDS</span></>}</div>
              <div className={styles.cardFront}><div className={styles.rarity}>{reward?.rarity ?? "OURO"} · {reward ? "REVELADA" : "EXEMPLO VISUAL"}</div><div className={styles.cardPhoto}><Image src={reward ? envelopeRewardImage(reward.player, reward.rarity) : "/landing/arremates/messi-ouro.webp"} alt={reward ? reward.player + " " + reward.rarity : "Foto de referência: figurinha Messi Ouro"} fill sizes="230px" unoptimized /></div><strong>{reward?.player ?? "Lionel Messi"}</strong><small>{reward ? packName : "Foto real do nosso acervo"}</small></div>
            </div>
            <span className="envelope-cardReflection" aria-hidden="true" style={{ background: `radial-gradient(ellipse at ${50 + tilt.y * 1.5}% ${35 + tilt.x * 1.5}%, #fff6, transparent 65%)` }} />
            </div>
          </div>}
          <button type="button" className={styles.pack} disabled={phase !== "closed" || loading} aria-label={packCount > 1 ? "Abrir pacotinhos" : "Abrir pacotinho"} onClick={() => openEnvelope()}
            onPointerDown={event => { pointer.current = event.clientX; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerUp={event => { if (pointer.current !== null && event.clientX - pointer.current > 45) openEnvelope(); pointer.current = null; }} onPointerCancel={() => { pointer.current = null; }}>
            {packCount > 1 && <span className="envelope-packQueue" aria-hidden="true">
              {Array.from({length: Math.min(packCount - 1, 31)}, (_, i) => {
                const depth = (i + 1) / Math.max(8, Math.min(packCount - 1, 31));
                return <span key={i} className="envelope-queue-unit" style={{ zIndex: -i, transform: `translateY(${-depth * 12}%) scale(${1 - depth * .24})` }}>
                  <Image src={envelopePackImage(packImage)} alt="" fill sizes="240px" unoptimized style={{animationDelay: `${depth * .45}s`}} />
                  {phase === "opening" && <Image className="envelope-queue-seal" src={envelopePackImage(packImage)} alt="" fill sizes="240px" unoptimized style={{animationDelay: `${depth * .45}s`}} />}
                </span>;
              })}
            </span>}
            <span className={styles.packBody}><Image src={envelopePackImage(packImage)} alt="" fill sizes="270px" unoptimized /><span className={styles.foilSheen} />{!packImage.includes("-named-v2.") && <span className={styles.packArtwork}><small>{packName ? "PACOTINHO " + packName.toUpperCase() : edition.edition}</small><Image src="/brand/crest-v2.webp" width={110} height={128} alt="" unoptimized /><strong>{packName ? packName.toUpperCase() : <>ENVELOPES<br />DOS CARAS</>}</strong><span>COLECIONE GRANDES HISTÓRIAS</span><i>{edition.mark} / LEGENDS</i></span>}</span>
            <span className={styles.packSeal}><Image src={envelopePackImage(packImage)} alt="" fill sizes="270px" unoptimized /><span>PUXE PARA ABRIR <ArrowRight size={12} /></span></span>
          </button>
          <span className={styles.sparkleOne} aria-hidden="true">✦</span><span className={styles.sparkleTwo} aria-hidden="true">✧</span><span className={styles.sparkleThree} aria-hidden="true">✦</span>
          <p className={styles.stageCaption}>{phase === "closed" ? edition.subtitle : phase === "opening" ? "Uma nova história está se revelando…" : "Uma nova peça para a sua coleção."}</p>
        </div>
        <div className={styles.controls}>
          <div className={styles.status} role="status" aria-live="polite">{phase === "revealed" ? <><Check size={16} /> {reward ? `${reward.player} · ${reward.rarity}` : "Messi Ouro · resultado fixo de demonstração"}</> : <><Sparkles size={16} />{phase === "opening" ? "Abrindo seu envelope" : "Deslize o lacre ou toque para abrir"}</>}</div>
          {phase === "closed" && <button type="button" disabled={loading} className={styles.primary} onClick={() => openEnvelope()}>{loading ? "Preparando sua figurinha…" : packCount > 1 ? "Abrir pacotinhos" : "Abrir pacotinho"} <ArrowRight size={18} /></button>}
          {imageError && <p role="alert">{imageError}</p>}
          {phase === "opening" && !onBatchOpen && <button type="button" className={styles.secondary} onClick={() => finish(true)}>Pular animação <ChevronRight size={18} /></button>}
          {phase === "revealed" && <div className={styles.resultButtons}>{onOpenNext && <button type="button" className={styles.primary} disabled={nextLoading} onClick={onOpenNext}>
            {nextLoading ? "Abrindo o próximo…" : <>Abrir outro{nextPackName ? ` · ${nextPackName}` : ""} <ArrowRight size={17} /></>}</button>}<button type="button" className={styles.primary} onClick={() => onCollection ? onCollection() : collection.current?.showModal()}>{onCollection ? "Ver minha coleção" : "Ver coleção de exemplo"} <Layers3 size={17} /></button><button type="button" className={styles.replay} onClick={() => onExit ? onExit() : reset()}><RotateCcw size={16} /> {onExit ? "Voltar aos meus envelopes" : "Abrir novamente"}</button></div>}
          {phase === "revealed" && <div className="envelope-inspectControls"><p>Arraste a carta para explorar os reflexos e o ângulo.</p><button type="button" className={styles.secondary} onClick={() => { setBack(value => !value); setTilt({ x: 0, y: 0 }); }}>Ver {back ? "frente" : "verso"} <RotateCcw size={16} /></button></div>}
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
}
