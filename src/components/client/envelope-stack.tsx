"use client";
import Image from "next/image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { envelopeImage } from "@/lib/envelope-images";
import { playEnvelopeSound } from "./envelope-sound";

type Item = { id: string; type: string; name: string; image: string };
type Reward = { player: string; rarity: string };
export function EnvelopeStack({ items, single, batch, empty }: {
  items: Item[]; single: (id: string) => void; batch: (ids: string[]) => Promise<Reward[]>; empty: ReactNode;
}) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(item.type);
    if (group) group.push(item); else groups.set(item.type, [item]);
  }
  const [selection, select] = useState<Item[]>([]);
  const [results, setResults] = useState<Reward[]>([]);
  const [shown, show] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sound, setSound] = useState(true);
  const [error, setError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const audio = useRef<AudioContext | null>(null);
  const pointer = useRef<number | null>(null);
  const waiting = selection.length > 1 && !busy && !results.length && !error;
  useEffect(() => () => { void audio.current?.close().catch(() => {}); }, []);
  useEffect(() => {
    if (shown >= results.length) return;
    const timer = setTimeout(() => {
      if (sound && audio.current) playEnvelopeSound(audio.current, results[shown].rarity);
      show(shown + 1);
    }, shown === 0 ? 100 : 650);
    return () => clearTimeout(timer);
  }, [results, shown, sound]);
  function choose(group: Item[]) {
    select(group); setResults([]); show(0); setError(""); modal.current?.showModal();
  }
  async function openAll() {
    if (!waiting || lock.current) return;
    lock.current = true; setBusy(true);
    if (sound) {
      try {
        audio.current ??= new AudioContext();
        void audio.current.resume().catch(() => {});
        playEnvelopeSound(audio.current, "lacre");
      } catch { /* Áudio opcional. */ }
    }
    try {
      const rewards = await batch(selection.map(item => item.id));
      setResults(rewards);
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) show(rewards.length);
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
  const latest = results[shown - 1];
  return <>
    {items.length ? <div className="pack-stack-list">{Array.from(groups, ([key, group]) =>
      <button className="pack-stack-row" key={key} onClick={() => choose(group)}>
        <Image unoptimized src={group[0].image} alt="" width={40} height={58} />
        <strong>{group[0].name}</strong><b>×{group.length}</b><span aria-hidden>›</span>
      </button>)}</div> : empty}
    <dialog aria-label="Abrir pacotinhos" ref={modal} className="client-pack-checkout pack-stack-dialog" onCancel={e => { if (busy) e.preventDefault(); }}>
      {selection[0] && <>
        <div className="client-checkout-header"><strong>{selection[0].name} · {selection.length}</strong>
          <button disabled={busy} aria-label="Fechar" onClick={() => modal.current?.close()}>×</button></div>
        {!results.length && <div className="pack-stack-stage" data-opening={busy} onPointerDown={e => {
          pointer.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId);
        }} onPointerCancel={() => { pointer.current = null; }} onPointerUp={e => {
          if (pointer.current !== null && Math.abs(e.clientX - pointer.current) > 44) void openAll();
          pointer.current = null;
        }}>{Array.from({length: Math.min(8, selection.length)}, (_, i) =>
          <Image unoptimized key={i} src={selection[0].image} alt="" width={110} height={164}
            style={{transform: `translate(${i * 7}px, ${-i * 3}px) rotate(${i * 1.8}deg)`, zIndex: 9-i, animationDelay: `${i * 45}ms`}} />)}</div>}
        <div className="pack-stack-actions">
          {!busy && !results.length && !error && <button className="client-envelope-textButton" onClick={() => {
            modal.current?.close(); single(selection[0].id);
          }}>Abrir 1</button>}
          {waiting && <><button className="client-envelope-add" onClick={() => void openAll()}>Abrir todos ({selection.length})</button>
            <small>Ou deslize sobre a pilha para abrir todos.</small></>}
          {(waiting || results.length > shown) && <button aria-pressed={sound} onClick={() => setSound(!sound)}>Som {sound ? "ligado" : "desligado"}</button>}
          {busy && <p role="status">Abrindo {selection.length} pacotes…</p>}
          {error && <p role="alert">{error}</p>}
          {latest && <div key={shown} className="pack-stack-reward" data-rarity={latest.rarity}>
            <Image unoptimized src={envelopeImage(latest.player, latest.rarity) ?? "/envelopes/card-back-v1.webp"} alt="" width={104} height={140}/>
            <strong>{latest.player}</strong><span>{latest.rarity} · {shown}/{results.length}</span></div>}
          {results.length > shown && <button onClick={() => show(results.length)}>Ver resumo</button>}
          {results.length > 0 && shown === results.length && <><h3>Figurinhas reveladas</h3>
            {Array.from(tally, ([key, {reward, count}]) => <p key={key}>{reward.player} · {reward.rarity} <b>×{count}</b></p>)}</>}
        </div>
      </>}
    </dialog>
  </>;
}
