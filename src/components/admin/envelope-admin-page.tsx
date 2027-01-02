import { DashboardDatePicker } from "@/components/admin/dashboard/dashboard-date-picker";
import Link from "next/link";
import { requireAdmin } from "@/lib/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { dashboardPeriod } from "@/lib/store-dashboard";
import { envelopeDelivery, envelopeMoney as money, envelopePaymentLabels, type EnvelopeCatalog, type EnvelopeOrder, type EnvelopeUnit } from "@/lib/envelopes";
import { EnvelopeAccessToggle, EnvelopeBoxButtons, EnvelopeConfigForm, EnvelopeReconcileButton } from "@/components/admin/envelope-admin-controls";

type Params = Record<string, string | string[] | undefined>;
type Stats = { gross_cents: number; fees_cents: number; refunds_cents: number; freight_cents: number; sold: number; orders: number; review_cents: number; opened: number; unopened: number; distribution: { rarity: string; quantity: number }[] };
type OrderRow = EnvelopeOrder & { customer: { name: string | null; phone_e164: string } };
type UnitRow = EnvelopeUnit & { customer: { name: string | null; phone_e164: string } };

export default async function EnvelopeAdminPage({ searchParams, view }: { searchParams: Promise<Params>; view: "resumo" | "compras" | "figurinhas" | "configuracao" }) {
  const { profile } = await requireAdmin(); const params = await searchParams;
  const one = (k: string) => typeof params[k] === "string" ? params[k] as string : "";
  const tab = view;
  const period = dashboardPeriod(params), db = createAdminClient();
  const page = Math.max(1, Math.min(10000, Number.parseInt(one("page")) || 1));
  const dayFrom = period.startUtc, dayEnd = period.endUtc;
  // Stats so na visao geral e catalogo so na configuracao: as outras abas
  // nao pagam essas consultas (catalogo traz jogadores/probabilidades).
  const [statsResult, config, settings] = await Promise.all([
    tab === "resumo" ? db.rpc("envelope_dashboard_window", { p_from: period.startUtc, p_to: period.endUtc }) : Promise.resolve({ data: null, error: null }),
    tab === "configuracao" ? db.from("envelope_catalog").select("id,name,price_cents,image,players,chances,active").order("price_cents", { ascending: false }) : Promise.resolve({ data: [], error: null }),
    db.from("envelope_settings").select("id,pilot_only,enabled,fee_percent").eq("id", true).single(),
  ]);
  if (statsResult.error || config.error || settings.error) throw new Error("Não foi possível carregar os pacotinhos. Confira a migration do módulo.");
  const stats = (statsResult.data ?? { gross_cents: 0, fees_cents: 0, refunds_cents: 0, freight_cents: 0, sold: 0, orders: 0, review_cents: 0, opened: 0, unopened: 0, distribution: [] }) as Stats;
  const catalogs = (config.data ?? []) as EnvelopeCatalog[];
  const newYear = catalogs.find(c=>c.id==="ano-novo");
  if(newYear) {
    const balance = await db.from("envelope_new_year_stock").select("code",{count:"exact",head:true}).is("order_id",null);
    newYear.remaining = balance.count??undefined;
  }
  let orders: OrderRow[] = [], units: UnitRow[] = [], total = 0;
  if (tab === "compras") {
    let q = db.from("envelope_orders").select("id,code,created_at,kind,quantity,snapshot,amount_cents,status,mp_order_id,admin_grant_batch,customer:customers!inner(name,phone_e164)", { count: "exact" }).gte("created_at", dayFrom).lt("created_at", dayEnd);
    if (one("q")) q = q.ilike("customer.name", `%${one("q").replace(/[%_]/g, "")}%`);
    if (Object.keys(envelopePaymentLabels).includes(one("status"))) q = q.eq("status", one("status"));
    const result = await q.order("created_at", { ascending: false }).order("id").range((page - 1) * 50, page * 50 - 1);
    if (result.error) throw result.error; orders = result.data as unknown as OrderRow[]; total = result.count ?? 0;
  }
  if (tab === "figurinhas") {
    let q = db.from("envelope_units").select("id,customer_id,player,rarity,opened_at,logistics_id,customer:customers!inner(name,phone_e164),order:envelope_orders(id,code,catalog_id,snapshot,amount_cents,quantity,status,admin_grant_batch,grant_logistics:logistics_pending!envelope_orders_grant_logistics_id_fkey(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))),logistics:logistics_pending(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))", { count: "exact" })
      .not("opened_at", "is", null).gte("opened_at", dayFrom).lt("opened_at", dayEnd);
    if (one("q")) q = q.ilike("customer.name", `%${one("q").replace(/[%_]/g, "")}%`);
    if (["Lilás", "Bronze", "Prata", "Dourada"].includes(one("rarity"))) q = q.eq("rarity", one("rarity"));
    const result = await q.order("opened_at", { ascending: false }).order("id").range((page - 1) * 50, page * 50 - 1);
    if (result.error) throw result.error; units = (result.data as unknown as UnitRow[]).map(u => ({ ...u, logistics: u.logistics ?? u.order?.grant_logistics ?? null })); total = result.count ?? 0;
  }
  const nav = (id: string, p = 1) => { const q = new URLSearchParams({ tab: id, period: period.preset, from: period.fromTime, to: period.toTime, page: String(p) }); if (one("q")) q.set("q", one("q")); if (one("status")) q.set("status", one("status")); if (one("rarity")) q.set("rarity", one("rarity")); q.delete("tab"); return `/admin/pacotinhos/${id === "resumo" ? "visao-geral" : id}?${q}`; };
  const net = Number(stats.gross_cents) - Number(stats.fees_cents) - Number(stats.refunds_cents) - Number(stats.review_cents);
  const inputClass = "rounded-md border bg-background px-3 py-2 text-sm";
  return <main className="space-y-6 p-4 md:p-7"><header className="flex flex-wrap items-start justify-between gap-4"><div>{settings.data.pilot_only && <p className="mb-2 text-sm text-amber-700">Piloto restrito: somente as contas autorizadas podem acessar e comprar. A opção de vendas não remove essa restrição.</p>}<h1 className="text-2xl font-bold">{{resumo: "Visão geral", compras: "Compras", figurinhas: "Figurinhas distribuídas", configuracao: "Configurações"}[tab]}</h1><p className="mt-1 text-sm text-muted-foreground">Faturamento, compras, figurinhas distribuídas e separação.</p></div><EnvelopeReconcileButton disabled={profile.role === "viewer"} /></header>

    {tab !== "configuracao" && <section className="grid gap-3" aria-label="Período dos pacotinhos">
      <div className="flex flex-wrap gap-1">{([["today","Hoje"],["7d","7 dias"],["30d","30 dias"]] as const).map(([preset,label]) =>
        <Link key={preset} href={`/admin/pacotinhos/${tab === "resumo" ? "visao-geral" : tab}?period=${preset}`}
          aria-current={period.preset === preset ? "page" : undefined}
          className={`rounded-md px-3 py-2 text-sm ${period.preset === preset ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>{label}</Link>
      )}</div>
      <DashboardDatePicker key={period.startUtc + period.endUtc} period={{from:period.fromTime,to:period.toTime}}
        today={period.today} store actionPath={`/admin/pacotinhos/${tab === "resumo" ? "visao-geral" : tab}`}
        filters={Object.fromEntries(["q","status","rarity"].filter(key => one(key)).map(key => [key,one(key)]))} />
      {period.error && <p role="alert" className="text-sm text-destructive">{period.error}</p>}
      {tab !== "resumo" && <form className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="from" value={period.fromTime} /><input type="hidden" name="to" value={period.toTime} />
        <label className="grid gap-1 text-xs">Cliente<input name="q" defaultValue={one("q")} placeholder="Nome do cliente" className={inputClass} /></label>{tab === "compras" && <select aria-label="Situação do pagamento" name="status" defaultValue={one("status")} className={inputClass}><option value="">Todos os pagamentos</option>{Object.entries(envelopePaymentLabels).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select>}{tab === "figurinhas" && <select aria-label="Raridade" name="rarity" defaultValue={one("rarity")} className={inputClass}><option value="">Todas as raridades</option>{["Lilás", "Bronze", "Prata", "Dourada"].map(r => <option key={r}>{r}</option>)}</select>}<button className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">Filtrar</button>
      </form>}
    </section>}
    {tab === "resumo" && <><section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[["Líquido dos pacotes", money(net)], ["Receita bruta", money(stats.gross_cents)], ["Taxas de pagamento", money(stats.fees_cents)], ["Estornos", money(stats.refunds_cents)], ["Frete líquido (separado)", money(stats.freight_cents)], ["Pacotes vendidos", stats.sold], ["Figurinhas reveladas", stats.opened], ["Pacotes para abrir (total)", stats.unopened]].map(([label, value]) => <div key={String(label)} className="rounded-xl border bg-card p-5"><p className="text-xs text-muted-foreground">{label}</p><strong className="mt-3 block text-2xl">{value}</strong></div>)}</section><p className="text-xs text-muted-foreground">Receitas por data da confirmação, no fuso de São Paulo. Líquido desconta a taxa registrada na compra, estornos e valores retidos em análise ({money(stats.review_cents)}). Frete separado. Taxas de pagamento são a soma das taxas registradas nas compras do período. Taxa atual para novas compras: {settings.data.fee_percent}%.</p><section className="rounded-xl border p-5"><h2 className="font-semibold">Distribuição por raridade no período</h2><div className="mt-4 flex flex-wrap gap-4">{stats.distribution.map(d => <p key={d.rarity}>{d.rarity}: <strong>{d.quantity}</strong></p>)}{!stats.distribution.length && <p className="text-sm text-muted-foreground">Ainda não houve aberturas neste período.</p>}</div></section></>}
    {tab === "compras" && <div className="overflow-auto rounded-xl border"><table className="w-full text-left text-sm"><thead className="bg-muted"><tr>{["Pedido / cadastro", "Cliente", "Conteúdo", "Valor", "Pagamento"].map(t => <th key={t} className="p-3">{t}</th>)}</tr></thead><tbody>{orders.map(o => <tr key={o.id} className="border-t"><td className="p-3">{o.code}<small className="block">{new Date(o.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</small></td><td className="p-3">{o.customer.name}<small className="block">{o.customer.phone_e164}</small></td><td className="p-3">{o.kind === "freight" ? "Frete dos pacotinhos" : `${o.quantity} × ${o.snapshot.name}`}</td><td className="p-3">{money(o.amount_cents)}</td><td className="p-3">{o.admin_grant_batch ? "Prêmio · sem cobrança" : envelopePaymentLabels[o.status]}<small className="block text-muted-foreground">{o.mp_order_id}</small></td></tr>)}</tbody></table>{!orders.length && <p className="p-5 text-sm text-muted-foreground">Nenhuma compra encontrada.</p>}</div>}
    {tab === "figurinhas" && <div className="overflow-auto rounded-xl border"><table className="w-full text-left text-sm"><thead className="bg-muted"><tr>{["Cliente", "Figurinha", "Origem / valor declarado", "Envio", "Separação"].map(t => <th key={t} className="p-3">{t}</th>)}</tr></thead><tbody>{units.map(u => <tr key={u.id} className="border-t"><td className="p-3">{u.customer.name}<small className="block">{u.customer.phone_e164}</small></td><td className="p-3">{u.player}<small className="block">{u.rarity}</small></td><td className="p-3">{u.order?.admin_grant_batch ? `Pacote prêmio · ${u.order.snapshot.name}` : u.order ? `${u.order.code} · ${u.order.snapshot.name}` : "Prêmio sorteio live"}<small className="block">{money(u.order ? u.order.amount_cents / u.order.quantity : 0)}</small></td><td className="p-3">{envelopeDelivery(u)}<small className="block">{u.logistics?.shipping_date?.split("-").reverse().join("/")}</small></td><td className="p-3">{u.logistics_id && <EnvelopeBoxButtons id={u.logistics_id} boxed={!!u.logistics?.moved_at} linked={!!u.logistics?.shipment_id} disabled={profile.role === "viewer" || (u.order !== null && u.order.status !== "paid") || !!u.logistics?.cancelled_at} />}</td></tr>)}</tbody></table>{!units.length && <p className="p-5 text-sm text-muted-foreground">Nenhuma figurinha encontrada.</p>}</div>}
    {["compras", "figurinhas"].includes(tab) && <div className="flex items-center justify-between text-sm"><span>{total} registro(s) · Página {page}</span><div className="flex gap-4">{page > 1 && <Link href={nav(tab, page - 1)}>Anterior</Link>}{page * 50 < total && <Link href={nav(tab, page + 1)}>Próxima</Link>}</div></div>}
    {tab === "configuracao" && <><p className="text-sm text-muted-foreground">Alterações valem para novas compras. Os pacotes já comprados mantêm preço, jogadores e probabilidades registrados. Ano Novo tem estoque por unidade física.</p>{profile.role === "owner" ? <><EnvelopeAccessToggle isPublic={!settings.data.pilot_only} /><EnvelopeConfigForm><label className="flex items-center gap-2"><input name="enabled" type="checkbox" defaultChecked={settings.data.enabled} /> Vendas de pacotinhos habilitadas</label><label className="grid max-w-xs gap-2 text-sm">Taxa sobre o pagamento (%)<input className={inputClass} name="fee_percent" type="number" min="0" max="100" step="0.001" defaultValue={settings.data.fee_percent} /></label><p className="text-xs text-muted-foreground">Taxa usada para calcular o líquido. Confira o percentual contratado com o provedor.</p></EnvelopeConfigForm><div className="grid items-start gap-4 lg:grid-cols-3">{catalogs.map(c => c.id==="ano-novo" ? <EnvelopeConfigForm key={c.id}>
      <input name="catalog_id" type="hidden" value={c.id} />
      <h2 className="text-xl font-bold">{c.name}</h2>
      <strong>{c.remaining??"—"} disponíveis</strong>
      <p>Prizm e Gold Crumple. Cada unidade física sai uma vez. Códigos com mais de uma cópia podem se repetir para o mesmo comprador.</p>
      <label><input type="checkbox" name="active" defaultChecked={c.active} /> Disponível</label>
      <p>R$ 35 por pacotinho · R$ 120 a cada 4 unidades.</p>
    </EnvelopeConfigForm> : <EnvelopeConfigForm key={c.id}><input name="catalog_id" type="hidden" value={c.id} /><h2 className="text-xl font-bold">{c.name}</h2><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={c.active} /> Disponível</label><label className="grid gap-2 text-sm">Embalagem<select name="image" defaultValue={c.image} className={inputClass}><option value="/envelopes/envelope-lendas-named-v2.png">Lendas · Preta</option><option value="/envelopes/envelope-estrelas-named-v2.png">Estrelas · Azul</option><option value="/envelopes/envelope-desafiante-named-v2.png">Desafiante · Verde</option><option value="/envelopes/envelope-natal-named-v2.webp">Natal das Legends — Especial</option></select></label><label className="grid gap-2 text-sm">Preço (R$)<input className={inputClass} name="price" type="number" min="0.01" step="0.01" defaultValue={c.price_cents / 100} /></label><div className="grid grid-cols-2 gap-3">{["Lilás", "Bronze", "Prata", "Dourada"].map((r, i) => <label key={r} className="grid gap-1 text-xs">{r} (%)<input className={inputClass} type="number" min="0" max="100" step="0.0001" name={`chance_${i}`} defaultValue={c.chances[i]} /></label>)}</div><label className="grid gap-2 text-sm">Jogadores (um por linha)<textarea name="players" className={`${inputClass} min-h-48`} defaultValue={c.players.join("\n")} /></label></EnvelopeConfigForm>)}</div></> : <p>Somente o proprietário pode alterar as configurações.</p>}</>}
    <Link className="inline-block text-sm underline" href="/admin/relatorios">Abrir relatórios de separação</Link>
  </main>;
}
