"use client";
import { EnvelopeStudio } from "@/components/concepts/envelope-studio";
import Image from "next/image";
import { EnvelopeRewardPhoto } from "./envelope-reward-photo";
import { useEnvelopeSound } from "@/components/client/envelope-sound-preference";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { envelopeRewardImage } from "@/lib/envelope-reward-image";
import { playEnvelopeSound } from "./envelope-sound";

type Item = { id: string; type: string; name: string; image: string; cardBackImage?: string };
type Reward = { player: string; rarity: string };
export function EnvelopeStack({ items, single, batch, empty, onCollection, initialIds = [] }: {
  initialIds?: string[]; items: Item[]; single: (id: string) => void; batch: (ids: string[]) => Promise<Reward[]>; empty: ReactNode; onCollection?: () => void;
}) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(item.type);
    if (group) group.push(item); else groups.set(item.type, [item]);
  }
  const [selection, select] = useState<Item[]>(() => items.filter(item => initialIds.includes(item.id)));
  const [results, setResults] = useState<Reward[]>([]);
  const [shown, show] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sound, setSound] = useEnvelopeSound();
  const [error, setError] = useState("");
  const screen = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const audio = useRef<AudioContext | null>(null);
  useEffect(() => {
    if (selection.length) screen.current?.scrollIntoView({block: "start"});
  }, [selection]);
  useEffect(() => () => { void audio.current?.close().catch(() => {}); }, []);
  useEffect(() => {
    if (!results.length || shown > results.length) return;
    const timer = setTimeout(() => {
      if (shown < results.length && sound && audio.current) playEnvelopeSound(audio.current, results[shown].rarity);
      show(shown + 1);
    }, shown === 0 ? 40 : 1300);
    return () => clearTimeout(timer);
  }, [results, shown, sound]);
  function choose(group: Item[]) {
    select(group); setResults([]); show(0); setError("");
  }
  async function openAll(withSound: boolean) {
    if (lock.current || selection.length < 2) return;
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
      const motion = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const [rewards] = await Promise.all([
        batch(selection.map(item => item.id)),
        motion ? new Promise<void>(resolve => setTimeout(resolve, 2350)) : Promise.resolve(),
      ]);
      setResults(rewards);
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) show(rewards.length + 1);
    }
    catch (e) { setError(e instanceof Error ? e.message : "Confira sua coleção e os pacotes restantes."); }
    finally { lock.current = false; setBusy(false); }
  }
  const tally = new Map<string, { reward: Reward; count: number }>();
  for (const reward of results) {
    const key = JSON.stringify([reward.player, reward.rarity]);
    const entry = tally.get(key);
    if (entry) entry.count++; else tally.set(key, { reward, count: 1 });
  }
  useEffect(() => {
    const next = results[shown];
    if (next) {const image = new window.Image(); image.src = envelopeRewardImage(next.player,next.rarity);}
  }, [results,shown]);
  const latest = results[shown - 1];
  if (!selection.length) return items.length ? <div className="pack-inventory">{Array.from(groups, ([key, group]) =>
    <article className="pack-inventory-card" key={key}>
      <div className="pack-inventory-art">
        <Image unoptimized src={envelopePackImage(group[0].image)} alt={group[0].name} width={230} height={345} />
        <b className="pack-inventory-count">×{group.length}</b>
      </div>
      <strong>{group[0].name}</strong>
      <button className="client-envelope-add" onClick={() => single(group[0].id)}>Abrir pacotinho</button>
      {group.length > 1 && <button className="pack-open-one" onClick={() => choose(group)}>Abrir todos ({group.length})</button>}
    </article>)}</div> : empty;
  return <div ref={screen} className="client-envelope-opening pack-batch-screen">
    <button className="client-envelope-back" disabled={busy} onClick={() => {select([]); setResults([]);}}>← Meus pacotinhos</button>
    {!results.length && !error && <EnvelopeStudio embedded packName={selection[0].name}
      packImage={selection[0].image} cardBackImage={selection[0].cardBackImage} packCount={selection.length} onBatchOpen={openAll} />}
    {error && <div className="client-envelope-empty"><p role="alert">{error}</p>
      <button disabled={busy} className="client-envelope-add" onClick={() => void openAll(sound)}>Retomar abertura</button>
      <p>Os pacotes já abertos mantêm as mesmas figurinhas.</p></div>}
    {results.length > 0 && <div className="pack-stack-actions">
          {latest && shown <= results.length && <div key={shown} className="pack-stack-reward" data-rarity={latest.rarity}>
            <EnvelopeRewardPhoto player={latest.player} rarity={latest.rarity} width={184} height={250} />
            <strong>{latest.player}</strong><span>{latest.rarity} · {shown}/{results.length}</span></div>}
          {results.length >= shown && <button onClick={() => show(results.length + 1)}>Ver resumo</button>}
          {results.length > 0 && shown > results.length && <div className="pack-result-grid">
            {Array.from(tally, ([key, {reward, count}]) => <article key={key}>
              <EnvelopeRewardPhoto player={reward.player} rarity={reward.rarity} thumbnail width={96} height={132} />
              <strong>{reward.player}</strong><span>{reward.rarity} <b>×{count}</b></span>
            </article>)}</div>}
    </div>}
    {results.length > 0 && shown > results.length && <div className="pack-stack-actions">
      {onCollection && <button className="client-envelope-add" onClick={onCollection}>Ver coleção</button>}
      <button className="pack-open-one" onClick={() => {select([]); setResults([]);}}>
        {items.length ? "Abrir mais" : "Meus pacotinhos"}</button>
    </div>}
  </div>;
}
