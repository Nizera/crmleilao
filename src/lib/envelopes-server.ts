import "server-only";
import { requireEnvelopeAccess, canUseEnvelopeSimulation } from "@/lib/envelope-access-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cancelPixOrder, createPixOrder, getOrder, qrFrom, targetChargeStatus, type MpOrder } from "@/lib/mercadopago";
import { nextShippingDate, shippingDateForReceivedDate } from "@/lib/lots";
import { spToday } from "@/lib/dates";
import { envelopeReservationDeadline, envelopeReservationExpired, type EnvelopeOrder, type EnvelopePanelState, type EnvelopeUnit } from "@/lib/envelopes";
import { isPurchasedPack, isEnvelopeCollection, type EnvelopeCollection } from "@/lib/envelope-collections";
import {albumOpenings} from "./envelope-album-server";
import {albumProgress,openingStatuses} from "./envelope-album";

export async function getEnvelopeOrder(id: string, customerId?: string): Promise<EnvelopeOrder> {
  let query = createAdminClient().from("envelope_orders").select("*").eq("id", id);
  if (customerId) query = query.eq("customer_id", customerId);
  const { data, error } = await query.single();
  if (error || !data) throw new Error("Pedido de pacotinhos não encontrado.");
  return data as EnvelopeOrder;
}
async function expireEnvelopeOrderWithoutPix(order: EnvelopeOrder): Promise<EnvelopeOrder> {
  const db = createAdminClient();
  // Sem Pix no provedor nao ha o que cancelar; expira localmente somente se
  // ninguem esta gerando o QR agora (claim recente), liberando o frete
  // reservado pelos triggers de obrigacao/reconciliacao.
  const staleClaim = new Date(Date.now() - 30_000).toISOString();
  const { error } = await db.from("envelope_orders").update({ status: "expired" })
    .eq("id", order.id).is("mp_order_id", null).in("status", ["creating", "pending"])
    .or(`pix_claimed_at.is.null,pix_claimed_at.lt.${staleClaim}`);
  if (error) throw error;
  return getEnvelopeOrder(order.id, order.customer_id);
}
export async function ensureEnvelopePix(order: EnvelopeOrder, signal = AbortSignal.timeout(20000)): Promise<EnvelopeOrder> {
  if (!["creating", "pending"].includes(order.status) || order.mp_order_id) return order;
  if (envelopeReservationExpired(order)) return expireEnvelopeOrderWithoutPix(order);
  const db = createAdminClient();
  const { data: customer, error } = await db.from("customers").select("name,email,cpf_cnpj").eq("id", order.customer_id).single();
  if (error || !customer?.email?.trim()) throw new Error("Preencha seu e-mail em Meus dados para gerar o Pix.");
  const { data: claim, error: claimError } = await db.rpc("claim_envelope_pix", { p_order: order.id });
  if (claimError) throw claimError;
  if (!claim) return getEnvelopeOrder(order.id, order.customer_id);
  const [firstName, ...rest] = (customer.name || "Cliente").trim().split(/\s+/);
  const document = (customer.cpf_cnpj ?? "").replace(/\D/g, "");
  // O provedor exige validade minima de 30 minutos no QR; o prazo que vale
  // para o cliente e o local, de 10 minutos (reservation_expires_at).
  const payment = await createPixOrder({ amount: order.amount_cents / 100,
    description: `${order.kind === "freight" ? "Frete dos pacotinhos" : "Pacotinhos dos Caras"} · ${order.code}`,
    externalReference: order.external_reference, payerEmail: customer.email.trim(), payerFirstName: firstName, payerLastName: rest.join(" ") || undefined,
    identification: [11, 14].includes(document.length) ? { type: document.length === 11 ? "CPF" : "CNPJ", number: document } : undefined,
  }, { waitForQr: false, signal, expirationMinutes: 30 });
  if (Math.round(payment.amount * 100) !== order.amount_cents) throw new Error("Valor divergente no Pix dos pacotinhos.");
  const result = await db.from("envelope_orders").update({ mp_order_id: payment.orderId, qr_code: payment.qrCode, qr_code_base64: payment.qrCodeBase64, ticket_url: payment.ticketUrl, expires_at: envelopeReservationDeadline(order) })
    .eq("id", order.id).or(`mp_order_id.is.null,mp_order_id.eq.${payment.orderId}`);
  if (result.error) throw result.error;
  const pending = await db.from("envelope_orders").update({ status: "pending" }).eq("id", order.id).eq("status", "creating");
  if (pending.error) throw pending.error;
  return getEnvelopeOrder(order.id, order.customer_id);
}
export async function settleEnvelopePayment(payment: MpOrder) {
  if (!payment.externalReference?.startsWith("pack_")) return;
  const target = targetChargeStatus(payment.status, payment.statusDetail);
  const refund = ["refunded", "charged_back"].includes(payment.status) || payment.statusDetail === "refunded";
  const status = payment.statusDetail === "partially_refunded" ? "review" : refund ? "refunded" : target === "approved" ? "paid" : target === "rejected" ? "failed" : target;
  if (!status) return;
  const db = createAdminClient();
  const args = {p_reference: payment.externalReference, p_mp_id: payment.id, p_amount: payment.amount, p_status: status, p_paid_at: payment.dateApproved};
  const { error } = await db.rpc("settle_envelope_payment", args);
  // An approval arriving after the reservation expired must not create unbacked units.
  if (status === "paid" && error?.code === "P2027") {
    const review = await db.rpc("settle_envelope_payment", {...args, p_status: "review"});
    if (review.error) throw review.error;
    return;
  }
  if (error) throw error;
}
export async function syncEnvelopeOrder(order: EnvelopeOrder, signal?: AbortSignal) {
  if (!order.mp_order_id) {
    if (["creating", "pending"].includes(order.status) && envelopeReservationExpired(order)) {
      await expireEnvelopeOrderWithoutPix(order);
    }
    return;
  }
  const matches = (payment: MpOrder | null): payment is MpOrder => Boolean(payment && payment.id === order.mp_order_id && payment.externalReference === order.external_reference && Math.round(payment.amount * 100) === order.amount_cents);
  let payment = await getOrder(order.mp_order_id, signal);
  if (!matches(payment)) throw new Error("Pagamento não localizado ou divergente.");
  // Confirma primeiro eventual pagamento concluido: o relogio nao desfaz
  // pagamento, e credito de frete nao cancela Pix ja pago.
  await settleEnvelopePayment(payment);
  if (targetChargeStatus(payment.status, payment.statusDetail)) return;
  const overdue = ["creating", "pending"].includes(order.status) && envelopeReservationExpired(order);
  // Frete embutido neste Pix ja coberto por credito adiado disponivel:
  // cancela para nunca cobrar o mesmo frete duas vezes.
  let duplicateFreight = false;
  if (!overdue && (order.kind === "freight" || (order.freight_cents ?? 0) > 0) && order.shipping_date) {
    const { data, error } = await createAdminClient().rpc("envelope_deferred_freight_credit", { p_customer: order.customer_id, p_day: order.shipping_date });
    if (error) throw error;
    duplicateFreight = data === true;
  }
  if (overdue || duplicateFreight) {
    await cancelPixOrder(order.mp_order_id, signal);
    // Falha/404/cancelamento em processamento nunca libera o frete por
    // conta propria: so a confirmacao do provedor liquida o pedido.
    payment = await getOrder(order.mp_order_id, signal);
    if (!matches(payment)) throw new Error("Cancelamento ainda não confirmado.");
    await settleEnvelopePayment(payment);
    if (!targetChargeStatus(payment.status, payment.statusDetail)) {
      throw new Error("Cancelamento ainda não confirmado.");
    }
    return;
  }
  const qr = qrFrom(payment.raw);
  const { error } = await createAdminClient().from("envelope_orders").update({
    ...(qr.qrCode ? { qr_code: qr.qrCode, qr_code_base64: qr.qrCodeBase64 } : {}),
    ...(qr.ticketUrl ? { ticket_url: qr.ticketUrl } : {}),
  }).eq("id", order.id).eq("mp_order_id", payment.id);
  if (error) throw error;
}
export async function loadActiveEnvelopeCatalogIds(): Promise<string[]> {
  const { data, error } = await createAdminClient().from("envelope_catalog").select("id").eq("active", true);
  if (error) throw new Error("Não foi possível carregar os pacotinhos.");
  return (data ?? []).map(row => row.id as string);
}
export async function loadEnvelopePanel(customerId: string): Promise<EnvelopePanelState> {
  const access = await requireEnvelopeAccess(customerId);
  const db = createAdminClient();
  const [settings, catalog, openDates, pilot] = await Promise.all([
    db.from("envelope_settings").select("enabled").eq("id", true).single(),
    db.from("envelope_catalog").select("*").eq("active", true).order("price_cents", { ascending: false }),
    db.from("logistics_pending").select("shipping_date").eq("customer_id", customerId)
      .eq("source_kind", "envelope").is("shipment_id", null).is("cancelled_at", null)
      .order("shipping_date", { ascending: true }).limit(500),
    canUseEnvelopeSimulation(customerId),
  ]);
  if (settings.error || catalog.error || openDates.error) throw new Error("Não foi possível carregar os pacotinhos. Confira a instalação do módulo.");
  const limited = catalog.data.find(pack => pack.id === "ano-novo");
  if (limited) {
    const stock = await db.from("envelope_new_year_stock").select("code",{count:"exact",head:true}).is("order_id",null);
    if (stock.error || stock.count === null) throw new Error("Não foi possível consultar o estoque de Ano Novo.");
    limited.remaining = stock.count;
  }
  // Frete separado por data de envio: um card por data em aberto. Item
  // antigo acumulado mira a próxima saída; pacotinho de segunda mira o
  // envio seguinte, sem interferir no envio de amanhã já pago/incluído.
  const today = spToday();
  const nextBatch = nextShippingDate(today);
  const freightDays = [...new Set((openDates.data ?? []).map(row =>
    [row.shipping_date as string, nextBatch].sort().at(-1) as string))].sort();
  if (!freightDays.length) freightDays.push(shippingDateForReceivedDate(today));
  const checkoutDay = shippingDateForReceivedDate(today);
  if (!freightDays.includes(checkoutDay)) freightDays.push(checkoutDay);
  freightDays.sort();
  const freightQuotes = await Promise.all(freightDays.map(day =>
    db.rpc("envelope_freight_quote", { p_customer: customerId, p_day: day })));
  if (freightQuotes.some(result => result.error)) throw new Error("Não foi possível carregar os pacotinhos. Confira a instalação do módulo.");
  const freights = freightQuotes.map(result => result.data);
  const freight = { data: freights[0] };
  const ready: EnvelopeUnit[] = [];
  for (let from = 0; ; from += 500) {
    const result = await db.from("envelope_units").select(unitSelect).eq("customer_id", customerId)
      .is("opened_at", null).not("order_id", "is", null).eq("order.status", "paid").order("created_at", {ascending:false}).order("id").range(from, from + 499);
    if (result.error) throw result.error;
    ready.push(...normalizeUnits(result.data as unknown as EnvelopeUnit[]));
    if (result.data.length < 500) break;
  }
  const [orders, collection, shipping] = await Promise.all([
    loadEnvelopeOrdersPage(customerId, 0), loadEnvelopeCollectionPage(customerId, 0),
    db.from("logistics_pending").select("id", {count:"exact", head:true}).eq("customer_id",customerId)
      .eq("source_kind","envelope").is("shipment_id",null).is("cancelled_at",null),
  ]);
  if (shipping.error) throw shipping.error;
  return { serverNow: Date.now(), enabled: access.sales_enabled, pilot: access.pilot_only, catalog: catalog.data.filter(pack => !pack.pilot_only || pilot),
    orders:orders.items, ordersTotal:orders.total, units:[...ready,...collection.items],
    collectionTotal:collection.total, hasShipping:ready.some(unit => !unit.order?.admin_grant_batch) || (shipping.count ?? 0) > 0, freight: freight.data, freights, checkoutFreight: freights[freightDays.indexOf(checkoutDay)] };
}
const unitSelect = "*,order:envelope_orders(id,code,catalog_id,snapshot,amount_cents,quantity,status,admin_grant_batch,customer_id,kind,paid_at,refunded_cents,grant_logistics_id,grant_logistics:logistics_pending!envelope_orders_grant_logistics_id_fkey(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))),logistics:logistics_pending(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))";
// Pacote prêmio: a separação é o PEN replacement vinculado à concessão.
function normalizeUnits(units: EnvelopeUnit[]): EnvelopeUnit[] {
  return units.map(unit => ({ ...unit,
    logistics: unit.logistics ?? unit.order?.grant_logistics ?? null }));
}
export async function loadEnvelopeUnits(customerId: string, ids: string[]): Promise<EnvelopeUnit[]> {
  const {data,error} = await createAdminClient().from("envelope_units").select(unitSelect).eq("customer_id",customerId).in("id",ids);
  if (error) throw error;
  const units=normalizeUnits(data as unknown as EnvelopeUnit[]);
  for (const unit of units) {
    if (unit.order?.catalog_id==="ano-novo" && isPurchasedPack(unit) && unit.opened_at) unit.discovery="new";
  }
  const editions=[...new Set(units.filter(u=>isPurchasedPack(u)&&u.order?.catalog_id!=="ano-novo").flatMap(u=>u.order?.catalog_id?[u.order.catalog_id]:[]))];
  if(!editions.length)return units;
  try {
    const history=await albumOpenings(customerId,editions);
    const statuses=openingStatuses(history,ids);
    const catalog=await createAdminClient().from("envelope_catalog").select("id,name,image,players,chances").in("id",editions);
    const progress=new Map((catalog.data??[]).map(e=>[e.id,albumProgress(e,history)]));
    for(const edition of catalog.data??[]){
      const current=progress.get(edition.id);
      if(current?.total&&current.owned===current.total&&history.some(h=>h.edition===edition.id&&statuses.get(h.id)==="new")){
        try{
          const {notifyCustomer}=await import("./notifications-server");
          await notifyCustomer({customerId,kind:"social",title:"Medalha conquistada!",body:edition.name,
            href:"/painel/envelopes/album?edicao="+encodeURIComponent(edition.id),dedupeKey:"album:"+edition.id});
        }catch{console.error("Aviso de medalha indisponível");}
      }
    }
    return units.map(unit=>isPurchasedPack(unit)&&unit.order?.catalog_id!=="ano-novo"?{...unit,discovery:statuses.get(unit.id),progress:progress.get(unit.order?.catalog_id??"")}:unit);
  } catch {
    // The opening already committed. A history outage must not hide the reward.
    return units;
  }
}
export async function loadEnvelopeOrdersPage(customerId: string, offset: number) {
  const {data,error,count} = await createAdminClient().from("envelope_orders").select("*",{count:"exact"})
    .eq("customer_id",customerId).is("admin_grant_batch",null).order("created_at",{ascending:false}).order("id").range(offset,offset+19);
  if (error) throw error;
  return {items:data as EnvelopeOrder[],total:count ?? 0};
}
export async function loadEnvelopeCollectionPage(customerId: string, offset: number, search = "", collection: EnvelopeCollection = "all") {
  if (!isEnvelopeCollection(collection)) throw new Error("Coleção inválida.");
  if (collection === "natal" || collection === "ano-novo") {
    const { data: allowed, error } = await createAdminClient().rpc("envelope_catalog_customer_access", { p_customer: customerId, p_catalog: collection });
    if (error) throw error;
    if (!allowed) throw new Error("Coleção disponível somente para as contas autorizadas.");
  }
  const columns=unitSelect.replace("order:envelope_orders(", "order:envelope_orders!inner(");
  let query = createAdminClient().from("envelope_units").select(columns,{count:"exact"})
    .eq("customer_id",customerId).eq("order.customer_id",customerId).eq("order.kind","pack").eq("order.status","paid")
      .not("order.paid_at","is",null).gt("order.amount_cents",0).eq("order.refunded_cents",0)
      .is("order.admin_grant_batch",null).is("order.grant_logistics_id",null).not("opened_at","is",null);
  if (collection !== "all") query = query.eq("order.catalog_id", collection);
  const term = search.replace(/[%_,().]/g, " ").trim();
  if (term) query = query.or(`player.ilike.%${term}%,rarity.ilike.%${term}%`);
  const {data,error,count} = await query.order("opened_at",{ascending:false}).order("id").range(offset,offset+23);
  if (error) throw error;
  return {items:normalizeUnits(data as unknown as EnvelopeUnit[]),total:count ?? 0};
}

export async function reconcileEnvelopePayments(budget = 10000) {
  const db = createAdminClient(), start = Date.now(); let checked = 0, failed = 0;
  for (let batch = 0; batch < 10 && Date.now() - start < budget - 1500; batch++) {
    const { data, error } = await db.rpc("claim_envelope_reconciliation");
    if (error) throw error;
    if (!data?.length) break;
    const results = await Promise.all((data as EnvelopeOrder[]).map(async row => {
      try {
        const signal = AbortSignal.timeout(Math.max(500, Math.min(7000, budget - (Date.now() - start))));
        const order = await ensureEnvelopePix(row, signal);
        await syncEnvelopeOrder(order, signal);
        return true;
      } catch { return false; }
    }));
    checked += results.length; failed += results.filter(v => !v).length;
  }
  return { checked, failed };
}
