"use client";
import { Volume2, VolumeX, X } from "lucide-react";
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
  const [aligned, setAligned] = useState(false);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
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
    if (group.length === 1) {
      single(group[0].id);
      return;
    }
    setAligned(false); pointer.current = null;
    select(group); setResults([]); show(0); setError(""); modal.current?.showModal();
  }
  async function openAll() {
    if (!aligned || !waiting || lock.current) return;
    lock.current = true; setBusy(true);
    if (sound) {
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
        motion ? new Promise<void>(resolve => setTimeout(resolve, 680)) : Promise.resolve(),
      ]);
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
    {items.length ? <div className="pack-inventory">{Array.from(groups, ([key, group]) =>
      <button type="button" className="pack-inventory-card" key={key}
        aria-label={`${group[0].name}, ${group.length} disponíveis. Abrir pacotinho`} onClick={() => choose(group)}>
        <span className="pack-inventory-art">
          <Image unoptimized src={group[0].image} alt="" width={230} height={345} />
          <b className="pack-inventory-count">×{group.length}</b>
        </span>
        <strong>{group[0].name}</strong>
        <span className="client-envelope-add">Abrir pacotinho</span>
      </button>)}</div> : empty}
    <dialog aria-label="Abrir pacotinhos" ref={modal} onClose={() => { setResults([]); show(0); }} className="client-pack-checkout pack-stack-dialog" onCancel={e => { if (busy) e.preventDefault(); }}>
      {selection[0] && <>
        <header className="pack-opening-header">
          <div><h2>{results.length ? "Suas figurinhas" : selection[0].name}</h2>
            <p>{results.length ? `${results.length} pacotinhos abertos` : `${selection.length} pacotinhos na pilha`}</p></div>
          {(waiting || results.length > shown) && <button type="button" aria-label={sound ? "Desligar som" : "Ligar som"} aria-pressed={sound}
            onClick={() => setSound(!sound)}>{sound ? <Volume2 size={18} /> : <VolumeX size={18} />}</button>}
          <button disabled={busy} aria-label="Fechar" onClick={() => modal.current?.close()}><X size={19} /></button>
        </header>
        {!results.length && (aligned ? <section className="pack-line-stage" data-opening={busy}>
          <p>{busy ? "Abrindo os lacres…" : "Siga a linha para abrir"}</p>
          <div className="pack-line-deck">
            {selection.slice(0, 32).map((item, i, visible) => {
              const depth = i / Math.max(visible.length - 1, 8);
              return <Image key={item.id} unoptimized src={item.image} alt="" width={230} height={345}
                style={{ zIndex: visible.length - i, transform: `translateY(${-depth * 18}%) scale(${1 - depth * .26})` }} />;
            })}
            <div className="pack-line-seal" onPointerDown={e => {
              if (!waiting || pointer.current) return;
              pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }} onPointerCancel={() => { pointer.current = null; }} onPointerUp={e => {
              const start = pointer.current;
              if (!start || start.id !== e.pointerId) return;
              pointer.current = null;
              const distance = Math.abs(e.clientX - start.x);
              if (distance >= e.currentTarget.clientWidth * .4 && Math.abs(e.clientY - start.y) < distance / 2) void openAll();
            }}><span aria-hidden="true">›</span></div>
          </div>
        </section> : <div className="pack-stack-stage">
          <Image unoptimized src={selection[0].image} alt="" width={230} height={345} />
        </div>)}
        <div className="pack-stack-actions">
          {!aligned && !busy && !results.length && !error && <button className="pack-open-one" onClick={() => {
            modal.current?.close(); single(selection[0].id);
          }}>Abrir 1 pacote</button>}
          {waiting && (aligned
            ? <button className="client-envelope-add" onClick={() => void openAll()}>Abrir {selection.length} pacotes</button>
            : <button className="client-envelope-add" onClick={() => setAligned(true)}>Abrir todos ({selection.length})</button>)}
          {busy && <p role="status">Abrindo {selection.length} pacotes…</p>}
          {error && <p role="alert">{error}</p>}
          {latest && shown < results.length && <div key={shown} className="pack-stack-reward" data-rarity={latest.rarity}>
            <Image unoptimized src={envelopeImage(latest.player, latest.rarity) ?? "/envelopes/card-back-v1.webp"} alt="" width={184} height={250}/>
            <strong>{latest.player}</strong><span>{latest.rarity} · {shown}/{results.length}</span></div>}
          {results.length > shown && <button onClick={() => show(results.length)}>Ver resumo</button>}
          {results.length > 0 && shown === results.length && <div className="pack-result-grid">
            {Array.from(tally, ([key, {reward, count}]) => <article key={key}>
              <Image unoptimized src={envelopeImage(reward.player, reward.rarity) ?? "/envelopes/card-back-v1.webp"}
                alt="" width={96} height={132} />
              <strong>{reward.player}</strong><span>{reward.rarity} <b>×{count}</b></span>
            </article>)}</div>}
        </div>
      </>}
    </dialog>
  </>;
}
