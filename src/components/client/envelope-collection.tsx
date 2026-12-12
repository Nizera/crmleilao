"use client";

import Image from "next/image";
import { EnvelopeCollectionCard } from "./envelope-collection-card";
import { envelopeCardBack, envelopeCollectionOptions, type EnvelopeCollection } from "@/lib/envelope-collections";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { ArrowRight, Package, PackageOpen, Search, Sparkles, Trash2, X } from "lucide-react";
import { packs, drawEnvelopeReward, type Pack } from "@/lib/envelope-demo";
import { envelopeSimulationSeed, addNatalSimulationSeed } from "@/lib/envelope-simulation-seed";
import { EnvelopeStudio } from "@/components/concepts/envelope-studio";
import { EnvelopeStack } from "./envelope-stack";
import { EnvelopeRarities } from "./envelope-rarities";
import "./envelope-client.css";

const rewardSchema = z.object({ player: z.string(), rarity: z.string() });
const recordSchema = z.object({ pack: z.enum(["lendas", "estrelas", "desafiante", "natal"]).optional(), reward: rewardSchema.optional(), id: z.string(), createdAt: z.string().datetime(), openedAt: z.string().datetime().nullable() });
const savedSchema = z.array(recordSchema);
type DemoEnvelope = z.infer<typeof recordSchema>;

function createDemoStore(storageKey: string, initial: DemoEnvelope[] = []) {
  let memory = initial.length ? JSON.stringify(initial) : "";
  let failed = false;
  const eventName = `envelope-demo:${storageKey}`;
  return {
    subscribe(notify: () => void) {
      window.addEventListener(eventName, notify);
      window.addEventListener("storage", notify);
      return () => { window.removeEventListener(eventName, notify); window.removeEventListener("storage", notify); };
    },
    snapshot() {
      try { return failed ? memory : localStorage.getItem(storageKey) ?? memory; } catch { failed = true; return memory; }
    },
    read(): DemoEnvelope[] {
      try { const raw = this.snapshot(); return raw ? savedSchema.parse(JSON.parse(raw)) : []; } catch { return []; }
    },
    save(next: DemoEnvelope[]) {
      memory = JSON.stringify(next);
      try { localStorage.setItem(storageKey, memory); } catch { failed = true; }
      window.dispatchEvent(new Event(eventName));
    },
    failed() { return failed; },
  };
}
const serverSnapshot = () => null;


function packOffer(pack: Pack) {
  const current = Math.round(Number(packs[pack].price.replace(",", ".")) * 100);
  const original = current + 5000;
  return {
    original: (original / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
    discount: (5000 / original * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%",
  };
}

function PackArtwork({ pack }: { pack: Pack }) {
  return <div className="client-pack-art">
    <Image unoptimized src={envelopePackImage(packs[pack].image)} width={230} height={345} alt={"Pacotinho " + packs[pack].name} />
  </div>;
}

export function ClientEnvelopeCollection({ customerId, administrativeSimulation = false }: { customerId: string; administrativeSimulation?: boolean }) {
  const [store] = useState(() => createDemoStore(
    (administrativeSimulation ? "ocdl:envelope-admin-simulation:100:v1:" : "ocdl:envelope-demo:v1:") + customerId,
    administrativeSimulation ? envelopeSimulationSeed(100) : []));
  const raw = useSyncExternalStore(store.subscribe, store.snapshot, serverSnapshot);
  const envelopes = useMemo(() => {
    try { return raw ? savedSchema.parse(JSON.parse(raw)) : []; } catch { return []; }
  }, [raw]);
  useEffect(() => {
    if (!administrativeSimulation || raw === null) return;
    const current = store.read();
    const upgraded = addNatalSimulationSeed(current);
    if (upgraded !== current) store.save(upgraded);
  }, [administrativeSimulation, raw, store]);
  const [tab, setTab] = useState<"catalog" | "envelopes" | "collection">(administrativeSimulation ? "envelopes" : "catalog");
  const [active, setActive] = useState<string | null>(null);
  const [pack, setPack] = useState<Pack>("lendas");
  const [quantity, setQuantity] = useState(1);
  const [query, setQuery] = useState("");
  const [collectionFilter, setCollectionFilter] = useState<EnvelopeCollection>("all");
  const [message, setMessage] = useState("");
  const confirm = useRef<HTMLDialogElement>(null);
  const purchasing = useRef(false);
  const activeEnvelope = envelopes.find(e => e.id === active);
  const unopened = envelopes.filter(e => !e.openedAt);
  const nextEnvelope = unopened.find(e => e.id !== active && (e.pack ?? "lendas") === (activeEnvelope?.pack ?? "lendas")) ?? unopened.find(e => e.id !== active);
  const collection = envelopes.filter(e => e.openedAt).sort((a, b) => b.openedAt!.localeCompare(a.openedAt!));
  const rewardOf = (e: DemoEnvelope) => e.reward ?? { player: "Lionel Messi", rarity: "Dourada" };
  const matching = collection.filter(e => {
    const reward = rewardOf(e);
    return (collectionFilter === "all" || collectionFilter === (e.pack ?? "lendas")) && (reward.player + " " + reward.rarity + " " + packs[e.pack ?? "lendas"].name).toLowerCase().includes(query.toLowerCase().trim());
  });
  function choose(id: Pack) {
    setPack(id); setQuantity(1); setMessage(""); confirm.current?.showModal();
  }
  function buyDemo() {
    if (purchasing.current || !confirm.current?.open) return;
    purchasing.current = true;
    try {
      const now = new Date().toISOString();
      const added = Array.from({ length: quantity }, () => ({
        id: crypto.randomUUID(), pack, createdAt: now, openedAt: null,
      }));
      store.save([...store.read(), ...added]);
      confirm.current?.close();
      setTab("envelopes");
      setMessage(quantity === 1 ? "Seu pacotinho está pronto. Abra quando quiser." : "Seus pacotinhos estão prontos para abrir.");
    } finally { purchasing.current = false; }
  }
  function startOpening(id: string) {
    const current = store.read();
    const item = current.find(e => e.id === id && !e.openedAt);
    if (!item) return;
    if (!item.reward) {
      const reward = drawEnvelopeReward(item.pack ?? "lendas");
      store.save(current.map(e => e.id === id ? { ...e, reward } : e));
    }
    setActive(id); setMessage("");
  }
  function reveal(id: string) {
    const current = store.read();
    if (!current.some(e => e.id === id && !e.openedAt && e.reward)) return;
    store.save(current.map(e => e.id === id ? { ...e, openedAt: new Date().toISOString() } : e));
  }
  const money = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const date = (value: string) => new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  if (raw === null) return <p role="status">Carregando seus pacotinhos…</p>;
  return <div className="client-envelope-collection">
    <nav className="client-envelope-sections" aria-label="Pacotinhos">
      <button aria-current={tab === "catalog" ? "page" : undefined} onClick={() => { setTab("catalog"); setActive(null); }}>Pacotinhos</button>
      <button aria-current={tab === "envelopes" ? "page" : undefined} onClick={() => { setTab("envelopes"); setActive(null); }}>Para abrir <span>{unopened.length}</span></button>
      <button aria-current={tab === "collection" ? "page" : undefined} onClick={() => { setTab("collection"); setActive(null); }}>Coleção <span>{collection.length}</span></button>
    </nav>
    <p role="status" className="client-envelope-feedback">{message}</p>
    {store.failed() && <p role="alert" className="client-envelope-demoNote">O navegador não conseguiu salvar a simulação. As descobertas poderão ser perdidas ao sair.</p>}
    {activeEnvelope ? <div className="client-envelope-opening">
      <button className="client-envelope-back" onClick={() => setActive(null)}>← Meus pacotinhos</button>
      <EnvelopeStudio key={activeEnvelope.id} embedded reward={activeEnvelope.reward}
        cardBackImage={envelopeCardBack(activeEnvelope.pack ?? "lendas")} packName={packs[activeEnvelope.pack ?? "lendas"].name} packImage={packs[activeEnvelope.pack ?? "lendas"].image}
        onOpenNext={nextEnvelope ? () => startOpening(nextEnvelope.id) : undefined}
        nextPackName={nextEnvelope ? packs[nextEnvelope.pack ?? "lendas"].name : undefined}
        onReveal={() => reveal(activeEnvelope.id)}
        onCollection={() => { setActive(null); setTab("collection"); }}
        onExit={() => setActive(null)} />
    </div> : tab === "catalog" ? <section className="client-pack-catalog" aria-label="Escolha seu pacotinho">
      <h2>Uma nova Legend espera por você.</h2>
      <p>Escolha o pacotinho e descubra quem pode vir.</p>
      <div className="client-pack-fan" data-pack-count={Object.keys(packs).length}>
        {(["natal", "estrelas", "lendas", "desafiante"] as Pack[]).map(id => <button key={id} type="button" className="client-pack-choice"
          onClick={() => choose(id)} aria-label={"Ver pacotinho " + packs[id].name + ", R$ " + packs[id].price}>
          <PackArtwork pack={id} />
          <span className="client-pack-offer">{id === "natal" ? <span className="client-pack-discount">Edição de Natal</span> : <><del className="client-pack-original">{packOffer(id).original}</del><span className="client-pack-discount">-{packOffer(id).discount}</span></>}</span>
          <span className="client-pack-price"><span className="client-pack-currency">R$</span><span>{packs[id].price.split(",")[0]}<span className="client-pack-cents">,{packs[id].price.split(",")[1]}</span></span></span>
        </button>)}
      </div>
      <p className="client-pack-hint">Toque em um pacote para ver os detalhes.</p>
      <div className="client-pack-benefits"><span><Package size={17} />1 figurinha por pacote</span><span><Sparkles size={17} />4 raridades</span></div>
    </section> : tab === "envelopes" ? <section>
      <div className="client-envelope-toolbar"><h2>Seus pacotinhos</h2><button className="client-envelope-textButton" onClick={() => setTab("catalog")}>Escolher mais</button></div>
      <EnvelopeStack items={unopened.map(e => ({ id: e.id, type: e.pack ?? "lendas", ...packs[e.pack ?? "lendas"], cardBackImage: envelopeCardBack(e.pack ?? "lendas") }))}
        single={startOpening} onCollection={() => setTab("collection")} batch={async ids => {
          const wanted = new Set(ids);
          const rewards: { player: string; rarity: string }[] = [];
          const openedAt = new Date().toISOString();
          const next = store.read().map(e => {
            if (!wanted.has(e.id)) return e;
            const reward = e.reward ?? drawEnvelopeReward(e.pack ?? "lendas");
            rewards.push(reward);
            return { ...e, reward, openedAt: e.openedAt ?? openedAt };
          });
          if (rewards.length !== ids.length) throw new Error("A pilha mudou. Feche e selecione os pacotes novamente.");
          store.save(next);
          return rewards;
        }} empty={<div className="client-envelope-empty"><PackageOpen size={32} /><h3>Sua próxima descoberta começa aqui.</h3><button className="client-envelope-add" onClick={() => setTab("catalog")}>Escolher um pacotinho</button></div>}/>
    </section> : <section>
      <div className="client-envelope-toolbar"><h2>Minha coleção <span className="client-envelope-count">{collection.length}</span></h2>
        <label className="envelope-collection-filter">Coleção<select aria-label="Filtrar por coleção" value={collectionFilter} onChange={e => setCollectionFilter(e.target.value as EnvelopeCollection)}>{envelopeCollectionOptions.filter(([id]) => id !== "live").map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="client-envelope-search"><Search size={16} /><input aria-label="Buscar figurinha" placeholder="Jogador ou raridade" value={query} onChange={e => setQuery(e.target.value)} /></label>
      </div>
      {matching.length ? <div className="client-envelope-ownedGrid">{matching.map(e => {
        const reward = rewardOf(e);
        return <article className="client-envelope-found" key={e.id} data-rarity={reward.rarity}>
          <EnvelopeCollectionCard player={reward.player} rarity={reward.rarity} catalogId={e.pack ?? "lendas"} />
          <div className="client-envelope-foundBody"><span className="client-envelope-rarity">{reward.rarity}</span><h3>{reward.player}</h3>
            <p>{packs[e.pack ?? "lendas"].name} · {date(e.openedAt!)}</p>
          </div>
        </article>;
      })}</div> : <div className="client-envelope-empty"><Sparkles size={32} /><h3>{query ? "Nenhuma figurinha encontrada." : "Toda descoberta tem um lugar aqui."}</h3><p>{query ? "Tente outro jogador ou raridade." : "Abra seu primeiro pacotinho para começar a coleção."}</p>{!query && <button className="client-envelope-add" onClick={() => setTab("catalog")}>Ver pacotinhos</button>}</div>}
    </section>}
    <p className="client-envelope-demoNote client-envelope-testNote">Modo de teste · compras gratuitas e aberturas ilimitadas. Descobertas salvas neste navegador.</p>
    {envelopes.length > 0 && <button className="client-envelope-clear" onClick={() => {
      if (window.confirm("Limpar os pacotinhos e descobertas desta simulação?")) { store.save(administrativeSimulation ? envelopeSimulationSeed(100) : []); setActive(null); setMessage(administrativeSimulation ? "Simulação reiniciada com 100 pacotinhos de cada tipo." : "Simulação limpa."); }
    }}><Trash2 size={14} /> Limpar simulação</button>}
    <dialog ref={confirm} className="client-pack-checkout pack-buy-dialog" aria-labelledby="pack-checkout-title">
      <div className="client-checkout-header"><span>Seu pacotinho</span><button type="button" aria-label="Fechar detalhes" onClick={() => confirm.current?.close()}><X size={22} /></button></div>
      <div className="pack-buy-body"><div className="client-checkout-product"><PackArtwork pack={pack} /><div><span className="client-checkout-eyebrow">PACOTINHOS DOS CARAS</span><h2 id="pack-checkout-title">{packs[pack].name}</h2><div className="client-pack-offer">{pack === "natal" ? <span className="client-pack-discount">Edição de Natal</span> : <><del className="client-pack-original">{packOffer(pack).original}</del><span className="client-pack-discount">-{packOffer(pack).discount}</span></>}</div><strong>R$ {packs[pack].price}</strong><p>1 figurinha física por pacotinho</p></div></div>
      <EnvelopeRarities />
      <details className="client-checkout-players"><summary>Ver os {packs[pack].players.length} jogadores</summary><p>{packs[pack].players.join(" · ")}</p><small>Mesma chance entre os jogadores de cada raridade.</small></details>
      <div className="client-checkout-quantity"><span>Quantidade</span><div><button aria-label="Diminuir quantidade" disabled={quantity <= 1} onClick={() => setQuantity(q => q - 1)}>−</button><output aria-live="polite">{quantity}</output><button aria-label="Aumentar quantidade" disabled={quantity >= 10} onClick={() => setQuantity(q => q + 1)}>+</button></div></div>
      </div><div className="pack-buy-footer"><div className="client-checkout-total"><span>Total</span><strong>{money(Number(packs[pack].price.replace(",", ".")) * quantity)}</strong></div>
      <button className="client-envelope-add client-checkout-submit" onClick={buyDemo}>Confirmar compra de teste <ArrowRight size={18} /></button>
      <p className="client-checkout-test">Gratuito nesta prévia. Após confirmar, seu pacote fica disponível em Para abrir.</p></div>
    </dialog>
  </div>;
}
