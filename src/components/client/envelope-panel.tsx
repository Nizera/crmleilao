"use client";
import Image from "next/image";
import { EnvelopeCollectionCard } from "./envelope-collection-card";
import { isPurchasedPack, envelopeCardBack, envelopeCollectionOf, envelopeCollectionOptions, type EnvelopeCollection } from "@/lib/envelope-collections";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2, PackageOpen, Search, Truck, X } from "lucide-react";
import { createEnvelopeOrderAction, getEnvelopePanelAction, getEnvelopeHistoryAction, openEnvelopeBatchAction, openEnvelopeAction } from "@/app/actions/envelopes";
import { EnvelopeStudio } from "@/components/concepts/envelope-studio";
import { mergeEnvelopeUnits, envelopeDelivery, envelopeMoney as money, envelopePaymentLabels, type EnvelopeCatalog, type EnvelopeOrder, type EnvelopePanelState, type EnvelopeUnit } from "@/lib/envelopes";
import { EnvelopeStack } from "./envelope-stack";
import { EnvelopeRarities } from "./envelope-rarities";
import { useEnvelopePayment } from "./use-envelope-payment";
import { EnvelopePaymentView } from "./envelope-payment-view";
import "./envelope-client.css";

import {clubSaving,clubPercent} from "@/lib/club-pricing";
const launchAt = Date.parse("2026-12-29T21:00:00-03:00");
function countdown(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}

export function EnvelopePanel({ initial, customerId,edition,clubPct=0 }: { edition?:string; clubPct?:number; initial: EnvelopePanelState; customerId: string }) {
  const [data, setData] = useState(initial), [tab, setTab] = useState("catalog");
  const [left, setLeft] = useState(() => launchAt - (initial.serverNow ?? launchAt));
  const waiting = left > -60000 && !data.catalog.some(p => p.id === "ano-novo") && initial.serverNow !== undefined;
  useEffect(() => {
    if (!waiting || !initial.serverNow) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const offset = initial.serverNow - Date.now();
    async function tick() {
      const remaining = launchAt - (Date.now() + offset);
      setLeft(Math.max(-59000,remaining));
      if (remaining <= 0) {
        try {
          const result = await getEnvelopePanelAction();
          if (cancelled) return;
          if (result.ok && (result.data.catalog.some(p => p.id === "ano-novo") || (result.data.serverNow ?? 0) >= launchAt + 60000)) {
            setLeft(-60000);
            setData(result.data);
            return;
          }
        } catch { /* Retry without enabling checkout on a stale page. */ }
      }
      if (!cancelled) timer = setTimeout(tick, remaining > 0 ? Math.min(remaining,1000) : 5000);
    }
    void tick();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [waiting, initial.serverNow]);
  const clock = left > 0 ? countdown(left) : "Aguarde";
  const [selected, setSelected] = useState<EnvelopeCatalog | null>(()=>initial.enabled&&edition?initial.catalog.find(p=>p.id===edition)??null:null), [quantity, setQuantity] = useState(1);
  const [active, setActive] = useState<string | null>(null);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [message, setMessage] = useState(""), [pending, setPending] = useState(false), [query, setQuery] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const [collectionFilter, setCollectionFilter] = useState<EnvelopeCollection>("all");
  const [searchResults, setSearchResults] = useState<EnvelopeUnit[] | null>(null);
  const [searchTotal, setSearchTotal] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null), lock = useRef(false), key = useRef("");
  const {payment,checking,paused,error:paymentError,recoverable,showPayment,openPayment,closePayment,resumePayment,checkPayment} = useEnvelopePayment(customerId, state => {setData(state);});
  const comboSaving = selected?.id==="ano-novo" ? Math.floor(quantity/4)*2000 : 0;
  const subtotal = (selected?.price_cents??0)*quantity-comboSaving;
  const ready = data.units.filter(u => !u.opened_at && u.order?.status === "paid");
  const outstanding = data.orders.find(order => ["creating","pending","review"].includes(order.status));
  const collection = data.units.filter(u => u.opened_at && isPurchasedPack(u));
  const collectionOptions = envelopeCollectionOptions.filter(([id]) =>
    !["natal","ano-novo"].includes(id) || data.catalog.some(pack => pack.id === id) || collection.some(u=>u.order?.catalog_id===id));
  const current = data.units.find(u => u.id === active);
  const nextUnit = ready.find(u => u.order?.catalog_id === current?.order?.catalog_id) ?? ready[0];
  const normalized = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const matches = searchResults ?? collection.filter(u => (collectionFilter === "all" || envelopeCollectionOf(u) === collectionFilter) && normalized(`${u.player} ${u.rarity} ${u.order?.snapshot.name ?? "Prêmio sorteio live"}`).includes(normalized(query.trim())));
  const hasShipping = data.hasShipping ?? data.units.some(u => u.order?.status === "paid" && !u.order?.admin_grant_batch && (!u.logistics || (!u.logistics.shipment_id && !u.logistics.cancelled_at)));
  useEffect(() => {
    if(selected&&!key.current)key.current=crypto.randomUUID();
    if ((selected || showPayment) && !dialog.current?.open) dialog.current?.showModal();
  }, [selected, showPayment]);
  function choose(pack: EnvelopeCatalog) { key.current = crypto.randomUUID(); setSelected(pack); closePayment(); setQuantity(1); setMessage(""); }
  function close() { dialog.current?.close(); setSelected(null); closePayment(); }
  async function create(kind: "pack" | "freight", shippingDate?: string) {
    if (lock.current) return;
    lock.current = true; setPending(true); setMessage("");
    if (!key.current) key.current = crypto.randomUUID();
    try {
      const result = await createEnvelopeOrderAction({ requestKey: key.current, catalogId: selected?.id, expectedUnitPrice: selected?.price_cents, quantity: kind === "freight" ? 1 : quantity, kind, shippingDate });
      if (!result.ok) {
        setMessage(result.error);
        const state = await getEnvelopePanelAction();
        if (state.ok) {
          setData(state.data);
          if (selected?.id==="ano-novo") {
            const next = state.data.catalog.find(p=>p.id==="ano-novo");
            if (!next) dialog.current?.close();
            setSelected(next??null);
            setQuantity(q=>Math.min(q, next?.remaining||1));
          }
        }
        return;
      }
      setSelected(null); openPayment(result.data.order); setMessage(result.data.warning ?? "");
      const state = await getEnvelopePanelAction(); if (state.ok) setData(state.data);
    } catch { setMessage("Não foi possível concluir. Tente novamente para recuperar o mesmo pedido."); }
    finally { lock.current = false; setPending(false); }
  }
  function openPaidPurchase() {
    const units = ready.filter(unit => unit.order_id === payment?.id);
    if (!units.length) return;
    close(); setActive(null); setTab("ready");
    if (units.length === 1) setActive(units[0].id);
    else setBatchIds(units.map(unit => unit.id));
  }
  async function open(id: string) {
    if (lock.current) throw new Error("Aguarde a abertura em andamento.");
    lock.current = true; setPending(true); setMessage("");
    try {
      const result = await openEnvelopeAction(id);
      if (!result.ok) throw new Error(result.error);
      const unit=result.data.find(u=>u.id===id);
      if (!unit?.player || !unit.rarity) throw new Error("Resultado pendente.");
      updateOpened(result.data);
      return unit.rarity;
    }
    finally { lock.current = false; setPending(false); }
  }
  function updateOpened(opened: EnvelopeUnit[]) {
    setSearchResults(null);
    setData(previous => {
      const newlyOpened = opened.filter(unit => isPurchasedPack(unit) && !previous.units.some(old => old.id === unit.id && old.opened_at)).length;
      return {...previous, units:mergeEnvelopeUnits(previous.units,opened),
        collectionTotal:(previous.collectionTotal ?? previous.units.filter(u => u.opened_at && isPurchasedPack(u)).length) + newlyOpened};
    });
  }
  async function loadHistory(kind: "collection" | "orders", reset = false, filter = collectionFilter) {
    if (lock.current) return;
    lock.current = true; setHistoryBusy(true);
    try {
      const filtered = !!query.trim() || filter !== "all";
      reset = reset || (kind === "collection" && filtered && searchResults === null);
      const offset = reset ? 0 : kind === "orders" ? data.orders.length : (searchResults ?? collection).length;
      const result = await getEnvelopeHistoryAction(kind,offset,kind === "collection" ? query : "",filter);
      if (!result.ok) {setMessage(result.error);return;}
      if (result.kind === "orders") {
        const orders = result.items as EnvelopeOrder[];
        setData(previous => ({...previous, orders:reset ? orders : [...previous.orders,...orders.filter(item => !previous.orders.some(old => old.id === item.id))],ordersTotal:result.total}));
      } else {
        const units = result.items as EnvelopeUnit[];
        if (filtered) {setSearchResults(previous => reset ? units : mergeEnvelopeUnits(previous ?? [],units));setSearchTotal(result.total);}
        else {setSearchResults(null);setData(previous => ({...previous,units:reset ? [...previous.units.filter(u => !u.opened_at),...units] : mergeEnvelopeUnits(previous.units,units),collectionTotal:result.total}));}
      }
    } catch {setMessage("Não foi possível carregar. Tente novamente.");}
    finally {lock.current=false;setHistoryBusy(false);}
  }
  const artwork = (pack: EnvelopeCatalog) => <div className="client-pack-art"><Image unoptimized src={envelopePackImage(pack.image)} width={230} height={345} alt={`Pacotinho ${pack.name}`} /></div>;

  return <div className="client-envelope-collection">
    <nav className="client-envelope-sections" aria-label="Pacotinhos">{[["catalog", "Pacotinhos"], ["ready", `Para abrir (${ready.length})`], ["collection", `Coleção (${data.collectionTotal ?? collection.length})`]].map(([id, label]) => <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => { setTab(id); setActive(null); setBatchIds([]); }}>{label}</button>)}</nav>
    <p role="status" className="client-envelope-feedback">{message}{pending && <Loader2 className="inline size-4 animate-spin" />}</p>
    {(recoverable || outstanding) && !payment && !checking && <aside className="envelope-payment-resume"><div><strong>Acompanhe sua compra</strong><p>{paymentError || "Volte ao pagamento para conferir a confirmação do seu Pix."}</p></div><button className="client-envelope-textButton" onClick={() => {if (recoverable) resumePayment(); else if (outstanding) openPayment(outstanding);}}>Acompanhar pagamento</button></aside>}
    {hasShipping && (data.freights?.length ? data.freights : [data.freight]).map(freight => {
      const [year, month, day] = freight.shipping_date.split("-");
      const dateLabel = `${day}/${month}/${year}`;
      return <aside key={freight.shipping_date} className="envelope-shipping-card"><Truck size={24} /><div><strong>Envio das suas figurinhas · {dateLabel}</strong><p>{freight.status === "included" ? "Frete deste envio por nossa conta." : freight.status === "paid" ? `Frete pago para o envio de ${dateLabel}.` : freight.status === "existing" ? "Você já tem um Pix de frete deste envio em outro pedido. Conclua aquele pagamento." : `Frete fixo de R$ 20,00 para o envio de ${dateLabel}. Uma cobrança por envio.`}</p></div>
        {["due", "awaiting"].includes(freight.status) && <button disabled={pending} className="client-envelope-add" onClick={() => { key.current = crypto.randomUUID(); void create("freight", freight.shipping_date); }}>{freight.status === "awaiting" ? "Ver Pix do frete" : `Pagar frete de ${dateLabel} · R$ 20,00`}</button>}
        {freight.status === "existing" && <Link href="/painel">Ver pagamentos</Link>}
      </aside>;
    })}
    {current ? <EnvelopeStudio key={current.id} embedded packName={current.order?.snapshot.name ?? "Prêmio sorteio live"}
      packImage={current.order?.snapshot.image ?? ""} cardBackImage={envelopeCardBack(current.order?.catalog_id,current.order?.snapshot)}
      available={ready.filter(u=>u.order?.catalog_id===current.order?.catalog_id).length}
      editionId={current.order?.catalog_id} onCommit={()=>open(current.id)}
      reward={current.player && current.rarity ? { player:current.player,gift:!isPurchasedPack(current),rarity:current.rarity,discovery:current.discovery,
        edition:current.order?.catalog_id,progress:current.progress,unitId:current.id } : undefined}
      onOpenNext={nextUnit ? ()=>setActive(nextUnit.id) : undefined} nextPackName={nextUnit?.order?.snapshot.name}
      onCollection={()=>{setActive(null);setTab("collection");}} onExit={()=>{setActive(null);setTab("ready");}} />
      : tab === "catalog" ? <section className="client-pack-catalog"><h2>Uma nova Legend espera por você.</h2><p>Escolha seu pacotinho e conheça as possibilidades.</p>
        {!data.enabled && <p role="status">As vendas estão pausadas. Seus pacotes e sua coleção continuam disponíveis.</p>}
        {waiting && (
          <aside className="virada-preview" aria-label="Ano Novo das Legends, lançamento às 21h">
            <div className="virada-preview-art">
              <Image src="/envelopes/envelope-ano-novo-2027.png" alt="" width={120} height={180} sizes="120px" />
              <strong role="timer">{clock}</strong>
            </div>
            <div className="virada-preview-copy">
              <span>EDIÇÃO LIMITADA · 2027</span>
              <h3>Ano Novo das Legends</h3>
              <p>Prizm ou Gold Crumple</p>
              <small>{left > 0 ? "Hoje às 21h · Horário de Brasília" : "Atualizando disponibilidade…"}</small>
            </div>
          </aside>
        )}
        <div className="client-pack-fan" data-pack-count={data.catalog.length + Number(waiting)}>
          {waiting && <button type="button" className="client-pack-choice virada-locked" disabled aria-label="Ano Novo das Legends, disponível às 21h">
            <div className="client-pack-art"><Image unoptimized src="/envelopes/envelope-ano-novo-2027.png" width={230} height={345} alt="Ano Novo das Legends" /></div>
            <span className="client-pack-offer"><span className="client-pack-discount" role="timer">{clock}</span></span>
            <span className="client-pack-price">{money(3500)}</span>
          </button>}
          {[...data.catalog].sort((a, b) => ["ano-novo", "natal", "estrelas", "lendas", "desafiante"].indexOf(a.id) - ["ano-novo", "natal", "estrelas", "lendas", "desafiante"].indexOf(b.id)).map(pack => <button key={pack.id} className="client-pack-choice" disabled={!data.enabled || pending || pack.remaining===0} aria-label={`Ver pacotinho ${pack.name}`} onClick={() => choose(pack)}>{artwork(pack)}<span className="client-pack-offer">{pack.id === "ano-novo" ? <span className="client-pack-discount">{pack.remaining ? `${pack.remaining} disponíveis` : "Esgotado"}</span> : pack.id === "natal" ? <span className="client-pack-discount">Edição de Natal</span> : <><del className="client-pack-original">{money(pack.price_cents + 5000)}</del><span className="client-pack-discount">-{(5000 / (pack.price_cents + 5000) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span></>}</span><span className="client-pack-price">{money(pack.price_cents-clubSaving(pack.price_cents,clubPct))}</span></button>)}</div><p className="client-pack-hint">{clubPct>0?"Clube dos Caras · "+clubPercent(clubPct)+" de desconto nos pacotinhos":"Toque em um pacote para ver os detalhes."}</p><div className="client-pack-benefits"><span>1 figurinha por pacote</span><span>Veja as raridades de cada edição</span></div>
      </section> : tab === "ready" ? <section><div className="client-envelope-toolbar"><h2>Seus pacotinhos</h2></div><EnvelopeStack key={batchIds.join(",") || "inventory"} initialIds={batchIds} items={ready.map(u => ({ id: u.id, type: u.order?.catalog_id ?? u.order?.snapshot.id ?? "premio", name: u.order?.snapshot.name ?? "Prêmio sorteio live", image: u.order?.snapshot.image ?? "", cardBackImage:envelopeCardBack(u.order?.catalog_id,u.order?.snapshot) }))}
        single={setActive} onCollection={() => {setActive(null);setTab("collection");}} batch={async ids => {
          const rewards: import("@/lib/envelope-album").PackResult[] = [];
          for (let offset = 0; offset < ids.length; offset += 10) {
            const result = await openEnvelopeBatchAction(ids.slice(offset, offset + 10));
            if (!result.ok) throw new Error(result.error);
            updateOpened(result.data);
            rewards.push(...result.data.map(unit => ({player:unit.player!,gift:!isPurchasedPack(unit),rarity:unit.rarity!,discovery:unit.discovery,progress:unit.progress,unitId:unit.id,edition:unit.order?.catalog_id})));
          }
          return rewards;
        }} empty={<div className="client-envelope-empty"><PackageOpen size={32} /><h3>Nenhum pacotinho aguardando abertura.</h3><button className="client-envelope-add" onClick={() => setTab("catalog")}>Ver pacotinhos</button></div>}/></section>
      : <section><div className="client-envelope-toolbar"><h2>Minha coleção</h2><label className="envelope-collection-filter">Coleção<select aria-label="Filtrar por coleção" disabled={historyBusy || pending} value={collectionFilter} onChange={e => {const value = e.target.value as EnvelopeCollection;setCollectionFilter(value);setSearchResults(null);void loadHistory("collection",true,value);}}>{collectionOptions.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label><form className="client-envelope-search" onSubmit={e => {e.preventDefault();void loadHistory("collection",true);}}><Search size={16} /><input disabled={historyBusy} aria-label="Buscar figurinha" placeholder="Jogador ou raridade" value={query} onChange={e => {setQuery(e.target.value);setSearchResults(null);}} /><button disabled={historyBusy} type="submit">Buscar</button></form></div>{matches.length ? <div className="client-envelope-ownedGrid">{matches.map(unit => <article className="client-envelope-found" key={unit.id} data-rarity={unit.rarity}><EnvelopeCollectionCard player={unit.player!} rarity={unit.rarity!} catalogId={unit.order?.catalog_id} snapshot={unit.order?.snapshot} /><div className="client-envelope-foundBody"><span className="client-envelope-rarity">{unit.rarity}</span><h3>{unit.player}</h3><p>{envelopeDelivery(unit)} · {unit.order?.code}</p>{unit.logistics?.shipment?.tracking_code && <p>Rastreio: {unit.logistics.shipment.tracking_code}</p>}</div></article>)}</div> : <p className="client-envelope-empty">{query || collectionFilter !== "all" ? "Nenhuma figurinha encontrada nesta coleção." : "Abra um pacotinho comprado para começar sua coleção. Brindes não entram na coleção."}</p>}
      {matches.length < (searchResults ? searchTotal : data.collectionTotal ?? collection.length) &&
        <button className="client-envelope-textButton" disabled={historyBusy} onClick={() => void loadHistory("collection")}>Carregar mais figurinhas</button>}
    </section>}
    {data.orders.length > 0 && <details className="envelope-order-history"><summary>Minhas compras e pagamentos</summary>{Array.from(data.orders.reduce((days, order) => {
        const day = new Date(order.created_at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
        const group = days.get(day);
        if (group) group.push(order); else days.set(day, [order]);
        return days;
      }, new Map<string, EnvelopeOrder[]>()), ([day, orders]) => <section key={day} className="pack-payment-day">
        <h3>{day}</h3>{orders.map(order => <article key={order.id}>
          <div><strong>{order.kind === "freight" ? "Frete" : `${order.quantity} × ${order.snapshot.name}`}</strong><small>{order.code}</small></div>
          <div><strong>{money(order.amount_cents)}</strong><span>{envelopePaymentLabels[order.status]}</span></div>
          {["creating", "pending", "review"].includes(order.status) && <button className="client-envelope-textButton" onClick={() => { setSelected(null); openPayment(order); setMessage(""); }}>{order.status === "review" ? "Ver pagamento" : "Ver Pix"}</button>}
        </article>)}</section>)}{data.orders.length < (data.ordersTotal ?? data.orders.length) && <button disabled={historyBusy} className="client-envelope-textButton" onClick={() => void loadHistory("orders")}>Carregar mais pagamentos</button>}</details>}
    <dialog ref={dialog} className={selected ? "client-pack-checkout pack-buy-dialog" : "client-pack-checkout"} onCancel={close} aria-labelledby="envelope-checkout-title"><div className="client-checkout-header"><span>{payment ? "Seu pagamento" : "Seu pacotinho"}</span><button aria-label="Fechar detalhes" onClick={close}><X /></button></div>
      {selected && <><div className="pack-buy-body"><div className="client-checkout-product">{artwork(selected)}<div><h2 id="envelope-checkout-title">{selected.name}</h2><strong>{money(selected.price_cents)}</strong><p>1 figurinha física por pacotinho</p></div></div>{selected.id==="ano-novo" ? <section className="client-checkout-players">
        <strong>{selected.remaining} disponíveis</strong>
        <p>A cada 4 pacotes, pague R$ 120. A primeira compra paga libera a medalha de participante. Uma figurinha aleatória por pacote. Cada unidade em estoque tem a mesma chance. Você pode receber figurinhas repetidas, inclusive na mesma compra.</p>
        <details><summary>Ver os sets originais e a reposição</summary>
          <p><b>Prizm</b> · Paraguai, Turquia, Equador, México, Bósnia e Herzegovina, Escócia, República Tcheca e Tunísia.</p>
          <p><b>Gold Crumple</b> · Japão, Suécia, RD Congo, Argélia, Bósnia e Herzegovina, Iraque, Tunísia e Austrália.</p>
          <p>A reposição inclui figurinhas avulsas Gold Crumple dessas e de outras seleções. A disponibilidade varia conforme as vendas.</p>
        </details>
      </section> : <><EnvelopeRarities /><details className="client-checkout-players"><summary>Ver os {selected.players.length} jogadores</summary><p>{selected.players.join(" · ")}</p><small>Mesma chance entre os jogadores de cada raridade.</small></details></>}<div className="client-checkout-quantity"><span>Quantidade</span><div><button aria-label="Diminuir quantidade" disabled={quantity <= 1 || pending} onClick={() => setQuantity(q => q - 1)}>−</button><output>{quantity}</output><button aria-label="Aumentar quantidade" disabled={quantity >= Math.min(10,selected.remaining ?? 10) || pending} onClick={() => setQuantity(q => q + 1)}>+</button></div></div></div>{(() => { const saving=clubSaving(subtotal,clubPct); const cf = data.checkoutFreight; const freightCents = cf?.status === "due" ? 2000 : 0; const [y,m,d] = (cf?.shipping_date ?? "").split("-"); const label = cf ? `${d}/${m}/${y}` : ""; return <div className="pack-buy-footer">
        {selected.id==="ano-novo" && quantity<4 && (selected.remaining??0)>=4 &&
          <button type="button" disabled={pending} className="mb-2 w-full rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950" onClick={()=>{key.current=crypto.randomUUID();setQuantity(4);}}>
            <strong>Levar 4 por R$ 120</strong> · Economize R$ 20
          </button>}
        <div className="client-checkout-total"><span>{quantity} × {selected.name}</span><strong>{money(selected.price_cents * quantity)}</strong></div>{comboSaving>0&&<div className="client-checkout-total"><span>Combo de Ano Novo</span><strong>−{money(comboSaving)}</strong></div>}{saving>0&&<div className="client-checkout-total"><span>Clube · {clubPercent(clubPct)}</span><strong>−{money(saving)}</strong></div>}<div className="client-checkout-total"><span>Frete do envio{label ? ` de ${label}` : ""}</span><strong>{freightCents ? money(freightCents) : cf?.status === "existing" || cf?.status === "awaiting" ? "Já no Pix pendente · R$ 0,00" : "Já pago · R$ 0,00"}</strong></div><div className="client-checkout-total"><span>Total</span><strong>{money(subtotal - saving + freightCents)}</strong></div><p className="client-checkout-test">O frete é cobrado uma única vez neste envio e não será cobrado novamente em leilão, loja, rifa ou pacotinhos. O resultado de cada pacote fica salvo na sua conta.</p><button disabled={pending || quantity>(selected.remaining??10)} className="client-envelope-add client-checkout-submit" onClick={() => { void create("pack"); }}>Gerar Pix <ArrowRight size={18} /></button></div>; })()}</>}
      {payment && <EnvelopePaymentView order={payment} checking={checking} paused={paused} error={paymentError}
        available={ready.filter(unit => unit.order_id === payment.id).length} verify={() => {void checkPayment();}}
        open={openPaidPurchase} continueShopping={() => {close();setActive(null);setTab("catalog");}}/>}
      {!payment && (checking || recoverable) && !selected && <div className="envelope-payment-flow"><h2 id="envelope-checkout-title">{checking ? "Conferindo seu pagamento…" : "Acompanhar pagamento"}</h2>{checking && <Loader2 size={36} className="animate-spin"/>}<p role="status">{paymentError || "Estamos recuperando sua compra. Você não precisa gerar outro Pix."}</p>{!checking && <button className="client-envelope-add" onClick={resumePayment}>Verificar pagamento</button>}</div>}
      {message && <p role="status" className="client-checkout-test">{message}</p>}
    </dialog>
  </div>;
}
