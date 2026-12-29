"use client";

import Image from "next/image";
import { EnvelopeCollectionCard } from "./envelope-collection-card";
import { envelopeCardBack, envelopeCollectionOptions, type EnvelopeCollection } from "@/lib/envelope-collections";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { ArrowRight, Package, PackageOpen, Search, Layers3, Trash2, X } from "lucide-react";
import { reserveDemoCards } from "@/lib/new-year-demo";
import { packs, drawEnvelopeReward, type Pack } from "@/lib/envelope-demo";
import { envelopeSimulationSeed, addNatalSimulationSeed } from "@/lib/envelope-simulation-seed";
import { EnvelopeStudio } from "@/components/concepts/envelope-studio";
import { EnvelopeStack } from "./envelope-stack";
import { EnvelopeAlbums } from "./envelope-albums";
import { DiscoveryBadge } from "./envelope-discovery";
import { albumProgress, buildAlbum, openingStatuses } from "@/lib/envelope-album";
import { BookOpen, ChevronRight } from "lucide-react";
import { EnvelopeRarities } from "./envelope-rarities";
import "./envelope-client.css";

const rewardSchema = z.object({ player: z.string(), rarity: z.string() });
const recordSchema = z.object({ pack: z.enum(["lendas", "estrelas", "desafiante", "natal","ano-novo"]).optional(), reward: rewardSchema.optional(), id: z.string(), createdAt: z.string().datetime(), openedAt: z.string().datetime().nullable() });
const savedSchema = z.array(recordSchema);
type DemoEnvelope = z.infer<typeof recordSchema>;

function simulationHistory(rows:DemoEnvelope[]){
  return rows.flatMap(e=>e.openedAt&&e.reward?[{
    id:e.id,edition:e.pack??"lendas",openedAt:e.openedAt,...e.reward,
  }]:[]);
}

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

export function ClientEnvelopeCollection({ customerId, administrativeSimulation = false, availablePacks }: { customerId: string; administrativeSimulation?: boolean; availablePacks?: string[] }) {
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
  const [albumId,viewAlbum]=useState<string|null>(null);
  const albumBack=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!albumId)return;
    albumBack.current?.focus({preventScroll:true});
    albumBack.current?.scrollIntoView({block:"start"});
  },[albumId]);
  const history=useMemo(()=>simulationHistory(envelopes),[envelopes]);
  const statuses=useMemo(()=>history.length?openingStatuses(history,history.map(h=>h.id)):new Map<string,never>(),[history]);
  const [pack, setPack] = useState<Pack>("lendas");
  const [quantity, setQuantity] = useState(1);
  const [query, setQuery] = useState("");
  const [collectionFilter, setCollectionFilter] = useState<EnvelopeCollection>("all");
  const [message, setMessage] = useState("");
  const confirm = useRef<HTMLDialogElement>(null);
  const purchasing = useRef(false);
  const activeEnvelope = envelopes.find(e => e.id === active);
  const reserved=envelopes.filter(e=>e.pack==="ano-novo").length;
  const remaining=320-reserved;
  const unopened = envelopes.filter(e => !e.openedAt).sort((a,b)=>Number(b.pack==="ano-novo")-Number(a.pack==="ano-novo"));
  const nextEnvelope = unopened.find(e => e.id !== active && (e.pack ?? "lendas") === (activeEnvelope?.pack ?? "lendas")) ?? unopened.find(e => e.id !== active);
  const collection = envelopes.filter(e => e.openedAt).sort((a, b) => b.openedAt!.localeCompare(a.openedAt!));
  const rewardOf = (e: DemoEnvelope) => e.reward ?? { player: "Lionel Messi", rarity: "Dourada" };
  const editionId=activeEnvelope?.pack??"lendas";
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
      const current=store.read();
      const cards=pack==="ano-novo"?reserveDemoCards(current.filter(e=>e.pack===pack),quantity):[];
      if(pack==="ano-novo" && cards.length!==quantity){
        confirm.current.close();setMessage("Estoque de teste insuficiente.");return;
      }
      const added = Array.from({ length: quantity }, (_,index) => ({
        reward: cards[index],
        id: crypto.randomUUID(), pack, createdAt: now, openedAt: null,
      }));
      store.save([...current, ...added]);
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
  if(albumId){
    const albums=Object.entries(packs).filter(([id])=>id!=="ano-novo").map(([id,edition])=>buildAlbum({id,...edition},history));
    return <section className="grid gap-4">
      <button ref={albumBack} type="button" className="min-h-11 scroll-mt-24 justify-self-start underline" onClick={()=>viewAlbum(null)}>← Voltar aos pacotinhos de teste</button>
      <h2 className="text-xl font-bold">Meu álbum de teste</h2>
      <p className="text-sm">Estas descobertas ficam neste navegador. Elas não liberam trocas nem medalhas reais.</p>
      <EnvelopeAlbums simulation albums={albums} initial={Math.max(0,albums.findIndex(a=>a.id===albumId))}/>
    </section>;
  }
  return <div className="client-envelope-collection">
    {!activeEnvelope&&<button type="button" onClick={()=>viewAlbum(collection[0]?.pack??"lendas")}
      className="mb-3 flex min-h-14 w-full items-center gap-3 rounded-xl bg-[#092e25] px-4 text-left font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ouro">
      <BookOpen aria-hidden className="text-[#f5ce63]"/>Meus álbuns de teste<ChevronRight aria-hidden className="ml-auto text-[#f5ce63]"/>
    </button>}
    {!activeEnvelope&&administrativeSimulation&&<div className="mb-3 flex items-center gap-3 rounded-xl bg-[#08183b] p-3 text-sm text-white">
      {reserved>0&&<Image src="/envelopes/medals/ano-novo.png" unoptimized alt="Medalha de teste Virada 2027" width={50} height={50}/>}
      <div className="flex-1"><strong>Ano Novo · {remaining}/320</strong><p>{reserved?"Virada 2027 · Participante de teste":"4 por R$ 120 · Simulação"}</p></div>
      <button type="button" className="rounded-full bg-amber-300 px-3 py-2 font-bold text-black" disabled={!remaining} onClick={()=>choose("ano-novo")}>{remaining?"Testar":"Esgotado"}</button>
    </div>}
    <nav className="client-envelope-sections" aria-label="Pacotinhos">
      <button aria-current={tab === "catalog" ? "page" : undefined} onClick={() => { setTab("catalog"); setActive(null); }}>Pacotinhos</button>
      <button aria-current={tab === "envelopes" ? "page" : undefined} onClick={() => { setTab("envelopes"); setActive(null); }}>Para abrir <span>{unopened.length}</span></button>
      <button aria-current={tab === "collection" ? "page" : undefined} onClick={() => { setTab("collection"); setActive(null); }}>Coleção <span>{collection.length}</span></button>
    </nav>
    <p role="status" className="client-envelope-feedback">{message}</p>
    {store.failed() && <p role="alert" className="client-envelope-demoNote">O navegador não conseguiu salvar a simulação. As descobertas poderão ser perdidas ao sair.</p>}
    {activeEnvelope ? <div className="client-envelope-opening">
      <button className="client-envelope-back" onClick={() => setActive(null)}>← Meus pacotinhos</button>
      <EnvelopeStudio key={activeEnvelope.id} embedded editionId={editionId}
        available={unopened.filter(e=>(e.pack??"lendas")===editionId).length}
        reward={activeEnvelope.reward&&{...activeEnvelope.reward,discovery:statuses.get(activeEnvelope.id),
          edition:editionId,progress:editionId==="ano-novo"?undefined:albumProgress({id:editionId,...packs[editionId]},history)}}
        onViewAlbum={()=>{viewAlbum(activeEnvelope.pack??"lendas");setActive(null);}}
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
        {(["ano-novo","natal", "estrelas", "lendas", "desafiante"] as Pack[]).filter(id => id === "ano-novo" ? administrativeSimulation : !availablePacks || availablePacks.includes(id)).map(id => <button key={id} type="button" className="client-pack-choice"
          disabled={id==="ano-novo"&&!remaining} onClick={() => choose(id)} aria-label={"Ver pacotinho " + packs[id].name + ", R$ " + packs[id].price}>
          <PackArtwork pack={id} />
          <span className="client-pack-offer">{id==="ano-novo"?<span className="client-pack-discount">{remaining} disponíveis</span>:id === "natal" ? <span className="client-pack-discount">Edição de Natal</span> : <><del className="client-pack-original">{packOffer(id).original}</del><span className="client-pack-discount">-{packOffer(id).discount}</span></>}</span>
          <span className="client-pack-price"><span className="client-pack-currency">R$</span><span>{packs[id].price.split(",")[0]}<span className="client-pack-cents">,{packs[id].price.split(",")[1]}</span></span></span>
        </button>)}
      </div>
      <p className="client-pack-hint">Toque em um pacote para ver os detalhes.</p>
      <div className="client-pack-benefits"><span><Package size={17} />1 figurinha por pacote</span><span><Layers3 size={17} />Raridades por edição</span></div>
    </section> : tab === "envelopes" ? <section>
      <div className="client-envelope-toolbar"><h2>Seus pacotinhos</h2><button className="client-envelope-textButton" onClick={() => setTab("catalog")}>Escolher mais</button></div>
      <EnvelopeStack items={unopened.map(e => ({ id: e.id, type: e.pack ?? "lendas", ...packs[e.pack ?? "lendas"], cardBackImage: envelopeCardBack(e.pack ?? "lendas") }))}
        single={startOpening} onViewAlbum={viewAlbum} onCollection={() => setTab("collection")} batch={async ids => {
          const wanted = new Set(ids);
          const rewards = new Map<string,{player:string;rarity:string}>();
          const openedAt = new Date().toISOString();
          const next = store.read().map(e => {
            if (!wanted.has(e.id)) return e;
            const reward = e.reward ?? drawEnvelopeReward(e.pack ?? "lendas");
            rewards.set(e.id,reward);
            return { ...e, reward, openedAt: e.openedAt ?? openedAt };
          });
          if (rewards.size !== ids.length) throw new Error("A pilha mudou. Feche e selecione os pacotes novamente.");
          const opened=simulationHistory(next);
          const discoveries=openingStatuses(opened,ids);
          const edition=next.find(e=>e.id===ids[0])?.pack??"lendas";
          const progress=edition==="ano-novo"?undefined:albumProgress({id:edition,...packs[edition]},opened);
          store.save(next);
          return ids.map(id=>({...rewards.get(id)!,edition,progress,discovery:discoveries.get(id)}));
        }} empty={<div className="client-envelope-empty"><PackageOpen size={32} /><h3>Sua próxima descoberta começa aqui.</h3><button className="client-envelope-add" onClick={() => setTab("catalog")}>Escolher um pacotinho</button></div>}/>
    </section> : <section>
      <div className="client-envelope-toolbar"><h2>Minha coleção <span className="client-envelope-count">{collection.length}</span></h2>
        <label className="envelope-collection-filter">Coleção<select aria-label="Filtrar por coleção" value={collectionFilter} onChange={e => setCollectionFilter(e.target.value as EnvelopeCollection)}>{envelopeCollectionOptions.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="client-envelope-search"><Search size={16} /><input aria-label="Buscar figurinha" placeholder="Jogador ou raridade" value={query} onChange={e => setQuery(e.target.value)} /></label>
      </div>
      {matching.length ? <div className="client-envelope-ownedGrid">{matching.map(e => {
        const reward = rewardOf(e);
        return <article className="client-envelope-found" key={e.id} data-rarity={reward.rarity}>
          <EnvelopeCollectionCard player={reward.player} rarity={reward.rarity} catalogId={e.pack ?? "lendas"} />
          <div className="client-envelope-foundBody"><span className="client-envelope-rarity">{reward.rarity}</span><h3>{reward.player}</h3>
            <p>{packs[e.pack ?? "lendas"].name} · {date(e.openedAt!)}</p>
            {statuses.has(e.id)&&<DiscoveryBadge collectionOnly={e.pack==="ano-novo"} status={statuses.get(e.id)!}/>}
          </div>
        </article>;
      })}</div> : <div className="client-envelope-empty"><PackageOpen size={32} /><h3>{query ? "Nenhuma figurinha encontrada." : "Sua coleção ainda está vazia."}</h3><p>{query ? "Tente outro jogador ou raridade." : "Abra seu primeiro pacotinho para começar a coleção."}</p>{!query && <button className="client-envelope-add" onClick={() => setTab("catalog")}>Ver pacotinhos</button>}</div>}
    </section>}
    <p className="client-envelope-demoNote client-envelope-testNote">Modo de teste · compras gratuitas e aberturas ilimitadas. Descobertas salvas neste navegador.</p>
    {envelopes.length > 0 && <button className="client-envelope-clear" onClick={() => {
      if (window.confirm("Limpar os pacotinhos e descobertas desta simulação?")) { store.save(administrativeSimulation ? envelopeSimulationSeed(100) : []); setActive(null); setMessage(administrativeSimulation ? "Simulação reiniciada com 100 pacotinhos de cada tipo." : "Simulação limpa."); }
    }}><Trash2 size={14} /> Limpar simulação</button>}
    <dialog ref={confirm} className="client-pack-checkout pack-buy-dialog" aria-labelledby="pack-checkout-title">
      <div className="client-checkout-header"><span>Seu pacotinho</span><button type="button" aria-label="Fechar detalhes" onClick={() => confirm.current?.close()}><X size={22} /></button></div>
      <div className="pack-buy-body"><div className="client-checkout-product"><PackArtwork pack={pack} /><div><span className="client-checkout-eyebrow">PACOTINHOS DOS CARAS</span><h2 id="pack-checkout-title">{packs[pack].name}</h2><div className="client-pack-offer">{pack==="ano-novo"?<span className="client-pack-discount">Edição limitada</span>:pack === "natal" ? <span className="client-pack-discount">Edição de Natal</span> : <><del className="client-pack-original">{packOffer(pack).original}</del><span className="client-pack-discount">-{packOffer(pack).discount}</span></>}</div><strong>R$ {packs[pack].price}</strong><p>1 figurinha física por pacotinho</p></div></div>
      {pack==="ano-novo"?<section className="client-checkout-players">
        <strong>{remaining} de 320 disponíveis · Simulação</strong>
        <p>Uma figurinha aleatória por pacote, sem reposição. A primeira compra libera a medalha de participante de teste.</p>
        <details><summary>Ver os 16 sets da edição</summary>
          <p>Prizm · Paraguai, Turquia, Equador, México, Bósnia e Herzegovina, Escócia, República Tcheca e Tunísia.</p>
          <p>Gold Crumple · Japão, Suécia, RD Congo, Argélia, Bósnia e Herzegovina, Iraque, Tunísia e Austrália.</p>
        </details>
      </section>:<><EnvelopeRarities />
      <details className="client-checkout-players"><summary>Ver os {packs[pack].players.length} jogadores</summary><p>{packs[pack].players.join(" · ")}</p><small>Mesma chance entre os jogadores de cada raridade.</small></details></>}
      <div className="client-checkout-quantity"><span>Quantidade</span><div><button aria-label="Diminuir quantidade" disabled={quantity <= 1} onClick={() => setQuantity(q => q - 1)}>−</button><output aria-live="polite">{quantity}</output><button aria-label="Aumentar quantidade" disabled={quantity >= 10 || (pack==="ano-novo"&&quantity>=remaining)} onClick={() => setQuantity(q => q + 1)}>+</button></div></div>
      </div><div className="pack-buy-footer">
      {pack==="ano-novo"&&quantity<4&&remaining>=4&&<button type="button" onClick={()=>setQuantity(4)} className="mb-2 w-full rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950"><strong>Levar 4 por R$ 120</strong> · Economize R$ 20</button>}
      {pack==="ano-novo"&&quantity>=4&&<div className="client-checkout-total"><span>Combo de Ano Novo</span><strong>−{money(20*Math.floor(quantity/4))}</strong></div>}
      <div className="client-checkout-total"><span>Total</span><strong>{money(Number(packs[pack].price.replace(",", ".")) * quantity-(pack==="ano-novo"?20*Math.floor(quantity/4):0))}</strong></div>
      <button className="client-envelope-add client-checkout-submit" onClick={buyDemo}>Confirmar compra de teste <ArrowRight size={18} /></button>
      <p className="client-checkout-test">Gratuito nesta prévia. Após confirmar, seu pacote fica disponível em Para abrir.</p></div>
    </dialog>
  </div>;
}
