"use client";
import { EnvelopeCardBack, EnvelopeStudio } from "@/components/concepts/envelope-studio";
import Image from "next/image";
import { EnvelopeRewardPhoto } from "./envelope-reward-photo";
import { useEnvelopeSound } from "@/components/client/envelope-sound-preference";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { envelopeRewardImage } from "@/lib/envelope-reward-image";
import { playEnvelopeSound } from "./envelope-sound";
import {PackRoom} from "./pack-room";
import {PackProgress} from "./pack-progress";
import {DiscoveryBadge} from "./envelope-discovery";
import type {PackResult as Reward, DiscoveryStatus} from "@/lib/envelope-album";

type Item = { id: string; type: string; name: string; image: string; cardBackImage?: string };

export function EnvelopeStack({ items, single, batch, empty, onCollection, onViewAlbum, initialIds = [] }: {
  onViewAlbum?: (edition:string)=>void;
  initialIds?: string[]; items: Item[]; single: (id: string) => void; batch: (ids: string[]) => Promise<Reward[]>; empty: ReactNode; onCollection?: () => void;
}) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(item.type);
    if (group) group.push(item); else groups.set(item.type, [item]);
  }
  const [selection, select] = useState<Item[]>(() => items.filter(item => initialIds.includes(item.id)));
  const [results, setResults] = useState<Reward[]>([]);
  const [faceUp,flip]=useState(false);
  const [shown, show] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sound, setSound] = useEnvelopeSound();
  const [error, setError] = useState("");
  const [paused,pause]=useState(false);
  const [fast,accelerate]=useState(false);
  const [filter,filterBy]=useState<DiscoveryStatus|"all">("all");
  const lock = useRef(false);
  const audio = useRef<AudioContext | null>(null);
  useEffect(() => () => { void audio.current?.close().catch(() => {}); }, []);
  const [quantity,setQuantity]=useState<number|null>(null);
  const count=quantity??selection.length;
  const stage=useRef<HTMLDivElement>(null);
  // A quick second tap on Open can land on the new controls in the same spot.
  const [toolsReady, setToolsReady] = useState(false);
  useEffect(() => {
    if (!results.length) return;
    const unlock = setTimeout(() => setToolsReady(true), 850);
    return () => clearTimeout(unlock);
  }, [results]);
  // Keep the current angle and elapsed time when changing playback speed.
  useEffect(()=>{
    const animations=stage.current?.getAnimations?.({subtree:true})??[];
    for(const animation of animations){
      animation.updatePlaybackRate(fast?2:1);
      if(paused)animation.pause();
      else if(animation.playState==="paused")animation.play();
    }
  },[shown,faceUp,fast,paused,results]);
  function reveal(){
    if(faceUp||!results[shown-1])return;
    if(sound&&audio.current)playEnvelopeSound(audio.current,results[shown-1].rarity);
    flip(true);
  }
  function advance(){
    flip(false);
    show(shown+1);
  }
  function choose(group: Item[]) {
    setToolsReady(false);
    setQuantity(null);flip(false);pause(false);accelerate(false);filterBy("all");select(group); setResults([]); show(0); setError("");
  }
  const [fullMotion,setFullMotion]=useState(false);
  async function openAll(withSound: boolean, motion = !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    if (lock.current || count < 2 || count > selection.length) return;
    setError(""); setSound(withSound);
    lock.current = true; setBusy(true);
    if (withSound) {
      try {
        audio.current ??= new AudioContext();
        void audio.current.resume().catch(() => {});
        playEnvelopeSound(audio.current, "lacre");
      } catch { /* Áudio opcional. */ }
    }
    try {
      setFullMotion(motion);
      const [rewards] = await Promise.all([
        batch(selection.slice(0,count).map(item => item.id)),
        motion ? new Promise<void>(resolve => setTimeout(resolve, 2350)) : Promise.resolve(),
      ]);
      if(rewards.length!==count)throw new Error("Resultado incompleto. Retome para conferir a mesma seleção.");
      setResults(rewards);
      show(1);
    }
    catch (e) { setError(e instanceof Error ? e.message : "Confira sua coleção e os pacotes restantes."); }
    finally { lock.current = false; setBusy(false); }
  }
  const tally = new Map<string, { reward: Reward; count: number }>();
  for (const reward of results) {
    if(filter!=="all"&&reward.discovery!==filter)continue;
    const key = JSON.stringify([reward.player, reward.rarity,!!reward.gift]);
    const entry = tally.get(key);
    if (entry) {entry.count++;if(reward.discovery==="new")entry.reward=reward;} else tally.set(key, { reward, count: 1 });
  }
  useEffect(() => {
    const next = results[shown];
    if (next) {const image = new window.Image(); image.src = envelopeRewardImage(next.player,next.rarity);}
  }, [results,shown]);
  const celebrated=useRef(false);
  const resultHeading=useRef<HTMLHeadingElement>(null);
  const isSummary=shown>results.length;
  const hasResults=results.length>0;
  useEffect(()=>{
    if(hasResults)resultHeading.current?.focus();
    else celebrated.current=false;
  },[isSummary,hasResults]);
  useEffect(()=>{
    const progress=results.findLast(r=>!r.gift)?.progress;
    if(!isSummary||celebrated.current||!progress?.total||progress.owned!==progress.total||!results.some(r=>r.discovery==="new"))return;
    celebrated.current=true;
    if(sound&&audio.current)playEnvelopeSound(audio.current,"medalha");
  },[results,isSummary,sound]);
  useEffect(()=>{
    if(!sound){void audio.current?.close().catch(()=>{});audio.current=null;}
  },[sound]);
  const latest = results[shown - 1];
  if (!selection.length) return items.length ? <div className="pack-inventory">{Array.from(groups, ([key, group]) =>
    <article className="pack-inventory-card" key={key}>
      <div className="pack-inventory-art">
        <Image unoptimized src={envelopePackImage(group[0].image)} alt={group[0].name} width={230} height={345} />
        <b className="pack-inventory-count">×{group.length}</b>
      </div>
      <strong>{group[0].name}</strong>
      <button className="client-envelope-add" onClick={() => single(group[0].id)}>Selecionar pacote</button>
      {group.length > 1 && <button className="pack-open-one" onClick={() => choose(group)}>Abrir em lote ({group.length})</button>}
    </article>)}</div> : empty;
  const pack=selection[0];
  const summary=isSummary;
  const back=pack.cardBackImage||"/envelopes/card-back-v1.webp";
  const paidResult=results.findLast(r=>!r.gift);
  const progress=paidResult?.progress;
  const covered=progress?Math.max(0,progress.owned-results.filter(r=>r.discovery==="new").length):0;
  const visible=results.slice(0,faceUp||summary?shown:Math.max(0,shown-1));
  const fresh=visible.filter(r=>r.discovery==="new").length;
  const copies=visible.filter(r=>r.discovery==="duplicate").length;
  const gifts=visible.filter(r=>r.gift).length;
  const unknown=visible.length-fresh-copies-gifts;
  return <PackRoom name={pack.name} edition={pack.type} simulation={!!onViewAlbum} busy={busy} exit={()=>choose([])}>
    {!results.length && !error && <EnvelopeStudio embedded packName={selection[0].name}
      packImage={selection[0].image} cardBackImage={selection[0].cardBackImage} packCount={count} onBatchOpen={openAll}
      batchSize={selection.length>2?<label className="room-quantity">Quantidade
        <select value={count} disabled={busy} onChange={e=>setQuantity(Number(e.target.value))}>
          {Array.from({length:selection.length-1},(_,i)=><option key={i} value={i+2}>{i+2} de {selection.length}</option>)}
        </select>
      </label>:undefined} />}
    {error && <div className="client-envelope-empty"><p role="alert">{error}</p>
      <button disabled={busy} className="client-envelope-add" onClick={() => void openAll(sound,fullMotion)}>Retomar abertura</button>
      <p>Os pacotes já abertos mantêm as mesmas figurinhas.</p></div>}
    {results.length > 0 && <div className="room-batch" data-sequence={!summary} data-motion={fullMotion?"full":"gentle"}>
      {latest&&!summary&&<div className="sequence-stage" ref={stage} data-rarity={latest.rarity} data-up={faceUp}>
        {[2,1].map(depth=>shown+depth<=results.length&&<Image key={depth} className="sequence-queued" data-depth={depth}
          alt="" unoptimized src={back} width={250} height={330}/>)}
        <div key={shown} className="sequence-slide" onAnimationEnd={e=>{
          if(e.target===e.currentTarget&&e.animationName==="sequence-out"&&faceUp)advance();
        }}>
          <div className="room-stack-card" onAnimationEnd={e=>{
            if(e.target===e.currentTarget&&e.animationName==="room-turn")reveal();
          }}>
            <div className="room-stack-back" role="img" aria-label="Verso da figurinha" aria-hidden={faceUp}>
              <EnvelopeCardBack cardBackImage={back}/>
            </div>
            <div className="room-stack-front" aria-hidden={!faceUp}>
              <EnvelopeRewardPhoto player={latest.player} rarity={latest.rarity} width={250} height={330}/>
            </div>
          </div>
        </div>
      </div>}
      <div className="sequence-info">
        <h3 ref={resultHeading} tabIndex={-1}>{summary?"Resumo da abertura":"Figurinha "+shown+" de "+results.length}</h3>
        {!summary&&<div className="sequence-result" role="status">
          {faceUp&&latest?<div key={shown}>
            <strong>{latest.player}</strong>
            <span>{latest.rarity}</span>
            {latest.gift?<span>Brinde · Fora da coleção</span>:latest.discovery&&<DiscoveryBadge collectionOnly={latest.edition==="ano-novo"} status={latest.discovery}/>}
          </div>:<span>Revelando a próxima figurinha…</span>}
        </div>}
        <p>{summary&&results.length+" pacotinhos · "}{fresh} {fresh===1?"nova":"novas"} · {copies} {copies===1?"repetida":"repetidas"}{gifts>0&&" · "+gifts+(gifts===1?" brinde":" brindes")}{unknown>0&&" · "+unknown+" sem classificação"}</p>
        {!summary&&progress&&progress.total>0&&!unknown&&<div className="sequence-progress">
          <span>Álbum {pack.name}</span><b>{covered+fresh} / {progress.total}</b>
          <progress aria-label="Progresso do álbum" value={covered+fresh} max={progress.total}/>
        </div>}
      </div>
      {!summary?<div className="room-tools">
        <button disabled={!toolsReady} aria-pressed={paused} onClick={()=>pause(!paused)}>{paused?"Continuar":"Pausar"}</button>
        <button disabled={!toolsReady} aria-pressed={fast} onClick={()=>accelerate(!fast)}>{fast?"1×":"2×"}</button>
        <button disabled={!toolsReady} onClick={()=>show(results.length+1)}>Ver resumo</button>
        <button disabled={!toolsReady} aria-pressed={sound} onClick={()=>{if(!sound&&!audio.current){try{audio.current=new AudioContext();}catch{/* Sem áudio. */}}setSound(!sound);}}>{sound?"Desligar som":"Ligar som"}</button>
      </div>:<>
        {paidResult?<PackProgress result={paidResult} name={pack.name} fresh={fresh} duplicate={false}
          onViewAlbum={onViewAlbum?()=>onViewAlbum(pack.type):undefined}/>:<p>Brindes não contam para a coleção nem para a medalha.</p>}
        <div className="room-tools">
          <button aria-pressed={filter==="all"} onClick={()=>filterBy("all")}>Todas</button>
          <button disabled={!fresh} aria-pressed={filter==="new"} onClick={()=>filterBy("new")}>Novas</button>
          <button disabled={!copies} aria-pressed={filter==="duplicate"} onClick={()=>filterBy("duplicate")}>Repetidas</button>
        </div>
      </>}
          {results.length > 0 && shown > results.length && <div className="pack-result-grid">
            {Array.from(tally, ([key, {reward, count}]) => <article key={key}>
              <EnvelopeRewardPhoto player={reward.player} rarity={reward.rarity} thumbnail width={96} height={132} />
              <strong>{reward.player}</strong><span>{reward.rarity} <b>×{count}</b></span>
              {reward.gift?<span>Brinde</span>:reward.discovery&&<DiscoveryBadge collectionOnly={reward.edition==="ano-novo"} status={reward.discovery} extra={reward.discovery==="new"?count-1:0}/>}
            </article>)}</div>}
    </div>}
    {summary&&results.length>0&&<div className="room-tools">
      {onCollection&&<button onClick={onCollection}>Ver coleção</button>}
      <button onClick={()=>choose([])}>Meus pacotinhos</button>
    </div>}
  </PackRoom>;
}
