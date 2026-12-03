"use client";
import Image from "next/image";
import { EnvelopeRewardPhoto } from "./envelope-reward-photo";
import { envelopePackImage } from "@/lib/envelope-pack-image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Copy, Loader2, PackageOpen, Search, Truck, X } from "lucide-react";
import { createEnvelopeOrderAction, getEnvelopePanelAction, getEnvelopeHistoryAction, getEnvelopePaymentAction, openEnvelopeBatchAction, openEnvelopeAction } from "@/app/actions/envelopes";
import { EnvelopeStudio } from "@/components/concepts/envelope-studio";
import { mergeEnvelopeUnits, envelopeDelivery, envelopeMoney as money, envelopePaymentLabels, type EnvelopeCatalog, type EnvelopeOrder, type EnvelopePanelState, type EnvelopeUnit } from "@/lib/envelopes";
import { EnvelopeStack } from "./envelope-stack";
import { EnvelopeRarities } from "./envelope-rarities";
import "./envelope-client.css";

export function EnvelopePanel({ initial }: { initial: EnvelopePanelState }) {
  const [data, setData] = useState(initial), [tab, setTab] = useState("catalog");
  const [selected, setSelected] = useState<EnvelopeCatalog | null>(null), [quantity, setQuantity] = useState(1);
  const [payment, setPayment] = useState<EnvelopeOrder | null>(null), [active, setActive] = useState<string | null>(null);
  const [message, setMessage] = useState(""), [pending, setPending] = useState(false), [query, setQuery] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<EnvelopeUnit[] | null>(null);
  const [searchTotal, setSearchTotal] = useState(0);
  const [paymentClock, setPaymentClock] = useState(0);
  const [pollPaused, setPollPaused] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), lock = useRef(false), key = useRef("");
  const ready = data.units.filter(u => !u.opened_at && u.order.status === "paid");
  const collection = data.units.filter(u => u.opened_at);
  const current = data.units.find(u => u.id === active);
  const nextUnit = ready.find(u => u.order.catalog_id === current?.order.catalog_id) ?? ready[0];
  const normalized = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const matches = searchResults ?? collection.filter(u => normalized(`${u.player} ${u.rarity} ${u.order.snapshot.name}`).includes(normalized(query.trim())));
  const hasShipping = data.hasShipping ?? data.units.some(u => u.order.status === "paid" && (!u.logistics || (!u.logistics.shipment_id && !u.logistics.cancelled_at)));
  const paymentId = payment?.id, paymentStatus = payment?.status;
  const pixExpired = !!payment?.expires_at && paymentClock >= Date.parse(payment.expires_at);
  useEffect(() => {
    if (!paymentId) return;
    const timer = setInterval(() => setPaymentClock(Date.now()),15000);
    return () => clearInterval(timer);
  }, [paymentId]);

  useEffect(() => { if ((selected || payment) && !dialog.current?.open) dialog.current?.showModal(); }, [selected, payment]);
  useEffect(() => {
    if (!paymentId || !["creating", "pending"].includes(paymentStatus ?? "")) return;
    let disposed = false, checking = false, attempts = 0;
    const poll = async () => {
      if (checking || lock.current || document.visibilityState !== "visible") return;
      if (attempts++ > 45) {setPollPaused(true);return;}
      checking = true;
      try {
        const result = await getEnvelopePaymentAction(paymentId);
        if (disposed) return;
        if (!result.ok) { setMessage(result.error); return; }
        setPaymentClock(Date.now()); setPollPaused(false); setPayment(result.data);
        if (result.data.status === "paid") {
          const state = await getEnvelopePanelAction();
          if (disposed) return;
          if (state.ok) { setData(state.data); setSelected(null); setPayment(null); dialog.current?.close(); setTab(result.data.kind === "pack" ? "ready" : "collection"); setMessage("Pagamento confirmado."); }
        }
      } finally { checking = false; }
    };
    const timer = setInterval(() => { void poll().catch(() => { if (!disposed) setMessage("Não foi possível consultar agora. Seu Pix foi mantido."); }); }, 5000);
    return () => { disposed = true; clearInterval(timer); };
  }, [paymentId, paymentStatus]);

  function choose(pack: EnvelopeCatalog) { key.current = crypto.randomUUID(); setSelected(pack); setPayment(null); setQuantity(1); setMessage(""); }
  function close() { dialog.current?.close(); setSelected(null); setPayment(null); }
  async function create(kind: "pack" | "freight") {
    if (lock.current) return;
    lock.current = true; setPending(true); setMessage("");
    if (!key.current) key.current = crypto.randomUUID();
    try {
      const result = await createEnvelopeOrderAction({ requestKey: key.current, catalogId: selected?.id, expectedUnitPrice: selected?.price_cents, quantity: kind === "freight" ? 1 : quantity, kind });
      if (!result.ok) {
        setMessage(result.error);
        const state = await getEnvelopePanelAction(); if (state.ok) setData(state.data);
        return;
      }
      setSelected(null); setPaymentClock(Date.now()); setPollPaused(false); setPayment(result.data.order); setMessage(result.data.warning ?? "");
      const state = await getEnvelopePanelAction(); if (state.ok) setData(state.data);
      if (result.data.order.status === "paid" && state.ok) { close(); setTab(kind === "pack" ? "ready" : "collection"); setMessage("Pagamento confirmado."); }
    } catch { setMessage("Não foi possível concluir. Tente novamente para recuperar o mesmo pedido."); }
    finally { lock.current = false; setPending(false); }
  }
  async function checkPayment() {
    if (!payment || lock.current) return; lock.current = true; setPending(true);
    try {
      const result = await getEnvelopePaymentAction(payment.id);
      if (!result.ok) { setMessage(result.error); return; }
      setPaymentClock(Date.now()); setPollPaused(false); setPayment(result.data);
      if (result.data.status === "paid") {
        const state = await getEnvelopePanelAction();
        if (state.ok) { setData(state.data); close(); setTab(result.data.kind === "pack" ? "ready" : "collection"); setMessage("Pagamento confirmado."); }
      }
    } catch { setMessage("Não foi possível consultar o pagamento. Tente novamente."); }
    finally { lock.current = false; setPending(false); }
  }
  async function open(id: string) {
    if (lock.current) return; lock.current = true; setPending(true); setMessage("");
    try { const result = await openEnvelopeAction(id); if (!result.ok) { setMessage(result.error); return; } updateOpened(result.data); setActive(id); }
    catch { setMessage("Não foi possível abrir agora. Tente novamente para recuperar a mesma figurinha."); }
    finally { lock.current = false; setPending(false); }
  }
  function updateOpened(opened: EnvelopeUnit[]) {
    setData(previous => {
      const newlyOpened = opened.filter(unit => !previous.units.some(old => old.id === unit.id && old.opened_at)).length;
      return {...previous, units:mergeEnvelopeUnits(previous.units,opened),
        collectionTotal:(previous.collectionTotal ?? previous.units.filter(u => u.opened_at).length) + newlyOpened};
    });
  }
  async function loadHistory(kind: "collection" | "orders", reset = false) {
    if (lock.current) return;
    lock.current = true; setHistoryBusy(true);
    try {
      reset = reset || (kind === "collection" && !!query.trim() && searchResults === null);
      const offset = reset ? 0 : kind === "orders" ? data.orders.length : (searchResults ?? collection).length;
      const result = await getEnvelopeHistoryAction(kind,offset,kind === "collection" ? query : "");
      if (!result.ok) {setMessage(result.error);return;}
      if (result.kind === "orders") {
        const orders = result.items as EnvelopeOrder[];
        setData(previous => ({...previous, orders:reset ? orders : [...previous.orders,...orders.filter(item => !previous.orders.some(old => old.id === item.id))],ordersTotal:result.total}));
      } else {
        const units = result.items as EnvelopeUnit[];
        if (query.trim()) {setSearchResults(previous => reset ? units : mergeEnvelopeUnits(previous ?? [],units));setSearchTotal(result.total);}
        else {setSearchResults(null);setData(previous => ({...previous,units:reset ? [...previous.units.filter(u => !u.opened_at),...units] : mergeEnvelopeUnits(previous.units,units),collectionTotal:result.total}));}
      }
    } catch {setMessage("Não foi possível carregar. Tente novamente.");}
    finally {lock.current=false;setHistoryBusy(false);}
  }
  const artwork = (pack: EnvelopeCatalog) => <div className="client-pack-art"><Image unoptimized src={envelopePackImage(pack.image)} width={230} height={345} alt={`Pacotinho ${pack.name}`} /></div>;

  return <div className="client-envelope-collection">
    {data.pilot && <aside className="rounded-xl border border-ouro/40 bg-amarelo/10 p-3 text-sm"><strong>Acesso antecipado</strong><p>Compras reais por Pix. Seus pacotinhos e figurinhas ficam registrados nesta conta.</p></aside>}
    <nav className="client-envelope-sections" aria-label="Pacotinhos">{[["catalog", "Pacotinhos"], ["ready", `Para abrir (${ready.length})`], ["collection", `Coleção (${data.collectionTotal ?? collection.length})`]].map(([id, label]) => <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => { setTab(id); setActive(null); }}>{label}</button>)}</nav>
    <p role="status" className="client-envelope-feedback">{message}{pending && <Loader2 className="inline size-4 animate-spin" />}</p>
    {hasShipping && <aside className="envelope-shipping-card"><Truck size={24} /><div><strong>Envio das suas figurinhas</strong><p>{data.freight.status === "included" ? "Vai junto dos seus lotes ou prêmios de rifa, sem frete adicional." : data.freight.status === "paid" ? "Frete pago para o próximo envio." : data.freight.status === "existing" ? "Você já tem um Pix de frete em outro pedido. Conclua aquele pagamento." : "Frete fixo de R$ 20,00 para suas figurinhas. Uma cobrança por envio."}</p></div>
      {["due", "awaiting"].includes(data.freight.status) && <button disabled={pending} className="client-envelope-add" onClick={() => { key.current = crypto.randomUUID(); void create("freight"); }}>{data.freight.status === "awaiting" ? "Ver Pix do frete" : "Pagar frete · R$ 20,00"}</button>}
      {data.freight.status === "existing" && <Link href="/painel">Ver pagamentos</Link>}
    </aside>}
    {current?.player && current.rarity ? <div className="client-envelope-opening"><button className="client-envelope-back" onClick={() => setActive(null)}>← Meus pacotinhos</button><EnvelopeStudio key={current.id} embedded packName={current.order.snapshot.name} packImage={current.order.snapshot.image} reward={{ player: current.player, rarity: current.rarity }} onOpenNext={nextUnit ? () => { void open(nextUnit.id); } : undefined} nextPackName={nextUnit?.order.snapshot.name} onReveal={() => {}} onCollection={() => { setActive(null); setTab("collection"); }} onExit={() => { setActive(null); setTab("ready"); }} /></div>
      : tab === "catalog" ? <section className="client-pack-catalog"><h2>Uma nova Legend espera por você.</h2><p>Escolha seu pacotinho e conheça as possibilidades.</p>
        {!data.enabled && <p role="status">As vendas estão pausadas. Seus pacotes e sua coleção continuam disponíveis.</p>}
        <div className="client-pack-fan">{[...data.catalog].sort((a, b) => ["estrelas", "lendas", "desafiante"].indexOf(a.id) - ["estrelas", "lendas", "desafiante"].indexOf(b.id)).map(pack => <button key={pack.id} className="client-pack-choice" disabled={!data.enabled || pending} aria-label={`Ver pacotinho ${pack.name}`} onClick={() => choose(pack)}>{artwork(pack)}<span className="client-pack-offer"><del className="client-pack-original">{money(pack.price_cents + 5000)}</del><span className="client-pack-discount">−{(5000 / (pack.price_cents + 5000) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span></span><span className="client-pack-price">{money(pack.price_cents)}</span></button>)}</div><p className="client-pack-hint">Toque em um pacote para ver os detalhes.</p><div className="client-pack-benefits"><span>1 figurinha por pacote</span><span>4 raridades</span></div>
      </section> : tab === "ready" ? <section><div className="client-envelope-toolbar"><h2>Seus pacotinhos</h2></div><EnvelopeStack items={ready.map(u => ({ id: u.id, type: u.order.catalog_id ?? u.order.snapshot.id, name: u.order.snapshot.name, image: u.order.snapshot.image }))}
        single={open} onCollection={() => {setActive(null);setTab("collection");}} batch={async ids => {
          const rewards: {player:string;rarity:string}[] = [];
          for (let offset = 0; offset < ids.length; offset += 10) {
            const result = await openEnvelopeBatchAction(ids.slice(offset, offset + 10));
            if (!result.ok) throw new Error(result.error);
            updateOpened(result.data);
            rewards.push(...result.data.map(unit => ({player:unit.player!,rarity:unit.rarity!})));
          }
          return rewards;
        }} empty={<div className="client-envelope-empty"><PackageOpen size={32} /><h3>Nenhum pacotinho aguardando abertura.</h3><button className="client-envelope-add" onClick={() => setTab("catalog")}>Ver pacotinhos</button></div>}/></section>
      : <section><div className="client-envelope-toolbar"><h2>Minha coleção</h2><form className="client-envelope-search" onSubmit={e => {e.preventDefault();void loadHistory("collection",true);}}><Search size={16} /><input aria-label="Buscar figurinha" placeholder="Jogador ou raridade" value={query} onChange={e => {setQuery(e.target.value);setSearchResults(null);}} /><button disabled={historyBusy} type="submit">Buscar</button></form></div>{matches.length ? <div className="client-envelope-ownedGrid">{matches.map(unit => <article className="client-envelope-found" key={unit.id} data-rarity={unit.rarity}><div className="client-envelope-foundPhoto"><EnvelopeRewardPhoto player={unit.player!} rarity={unit.rarity!} thumbnail width={580} height={768} /></div><div className="client-envelope-foundBody"><span className="client-envelope-rarity">{unit.rarity}</span><h3>{unit.player}</h3><p>{envelopeDelivery(unit)} · {unit.order.code}</p>{unit.logistics?.shipment?.tracking_code && <p>Rastreio: {unit.logistics.shipment.tracking_code}</p>}</div></article>)}</div> : <p className="client-envelope-empty">{query ? "Nenhuma figurinha encontrada." : "Abra seu primeiro pacotinho para começar sua coleção."}</p>}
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
          {["creating", "pending", "review"].includes(order.status) && <button className="client-envelope-textButton" onClick={() => { setSelected(null); setPayment(order); setMessage(""); }}>{order.status === "review" ? "Ver pagamento" : "Ver Pix"}</button>}
        </article>)}</section>)}{data.orders.length < (data.ordersTotal ?? data.orders.length) && <button disabled={historyBusy} className="client-envelope-textButton" onClick={() => void loadHistory("orders")}>Carregar mais pagamentos</button>}</details>}
    <dialog ref={dialog} className={selected ? "client-pack-checkout pack-buy-dialog" : "client-pack-checkout"} onCancel={() => { setSelected(null); setPayment(null); }} aria-labelledby="envelope-checkout-title"><div className="client-checkout-header"><span>{payment ? "Seu pagamento" : "Seu pacotinho"}</span><button aria-label="Fechar detalhes" onClick={close}><X /></button></div>
      {selected && <><div className="pack-buy-body"><div className="client-checkout-product">{artwork(selected)}<div><h2 id="envelope-checkout-title">{selected.name}</h2><strong>{money(selected.price_cents)}</strong><p>1 figurinha física por pacotinho</p></div></div><EnvelopeRarities /><details className="client-checkout-players"><summary>Ver os {selected.players.length} jogadores</summary><p>{selected.players.join(" · ")}</p><small>Mesma chance entre os jogadores de cada raridade.</small></details><div className="client-checkout-quantity"><span>Quantidade</span><div><button aria-label="Diminuir quantidade" disabled={quantity <= 1 || pending} onClick={() => setQuantity(q => q - 1)}>−</button><output>{quantity}</output><button aria-label="Aumentar quantidade" disabled={quantity >= 10 || pending} onClick={() => setQuantity(q => q + 1)}>+</button></div></div></div><div className="pack-buy-footer"><div className="client-checkout-total"><span>Total dos pacotes</span><strong>{money(selected.price_cents * quantity)}</strong></div><p className="client-checkout-test">O frete, quando necessário, é pago separadamente. O resultado de cada pacote fica salvo na sua conta.</p><button disabled={pending} className="client-envelope-add client-checkout-submit" onClick={() => { void create("pack"); }}>Gerar Pix <ArrowRight size={18} /></button></div></>}
      {payment && <div className="envelope-payment"><h2 id="envelope-checkout-title">{payment.kind === "freight" ? "Frete dos pacotinhos" : "Pagamento dos pacotinhos"}</h2><p>{payment.code} · {envelopePaymentLabels[payment.status]}</p><strong>{money(payment.amount_cents)}</strong>{payment.expires_at && <p>Validade do Pix: {new Date(payment.expires_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})} · horário de São Paulo</p>}
        {pixExpired && ["creating","pending"].includes(payment.status) && <p role="status">A validade deste Pix terminou. Consulte o pagamento para conferir a situação.</p>}
        {pollPaused && <p role="status">A consulta automática foi pausada. Toque em Consultar pagamento para atualizar.</p>}
{!pixExpired && payment.qr_code_base64 && ["creating", "pending"].includes(payment.status) && <Image unoptimized src={payment.qr_code_base64.startsWith("data:") ? payment.qr_code_base64 : `data:image/png;base64,${payment.qr_code_base64}`} width={240} height={240} alt="QR Code do Pix" />}{!pixExpired && payment.qr_code && ["creating", "pending"].includes(payment.status) && <><textarea readOnly aria-label="Pix copia e cola" value={payment.qr_code} /><button className="client-envelope-add" onClick={() => { void navigator.clipboard.writeText(payment.qr_code!).then(() => setMessage("Código Pix copiado.")).catch(() => setMessage("Selecione o código para copiar.")); }}><Copy size={16} /> Copiar Pix</button></>}{["creating", "pending"].includes(payment.status) && !payment.qr_code && <p>Preparando o QR Code. Consulte novamente em alguns segundos.</p>}<button disabled={pending} className="client-envelope-textButton" onClick={() => { void checkPayment(); }}>Consultar pagamento</button></div>}
      {message && <p role="status" className="client-checkout-test">{message}</p>}
    </dialog>
  </div>;
}
