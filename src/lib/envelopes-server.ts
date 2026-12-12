import "server-only";
import { requireEnvelopeAccess, canUseEnvelopeSimulation } from "@/lib/envelope-access-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPixOrder, getOrder, qrFrom, targetChargeStatus, type MpOrder } from "@/lib/mercadopago";
import { nextShippingDate, shippingDateForReceivedDate } from "@/lib/lots";
import { spToday } from "@/lib/dates";
import type { EnvelopeOrder, EnvelopePanelState, EnvelopeUnit } from "@/lib/envelopes";
import { isEnvelopeCollection, type EnvelopeCollection } from "@/lib/envelope-collections";

export async function getEnvelopeOrder(id: string, customerId?: string): Promise<EnvelopeOrder> {
  let query = createAdminClient().from("envelope_orders").select("*").eq("id", id);
  if (customerId) query = query.eq("customer_id", customerId);
  const { data, error } = await query.single();
  if (error || !data) throw new Error("Pedido de pacotinhos não encontrado.");
  return data as EnvelopeOrder;
}
export async function ensureEnvelopePix(order: EnvelopeOrder, signal = AbortSignal.timeout(20000)): Promise<EnvelopeOrder> {
  if (!["creating", "pending"].includes(order.status) || order.mp_order_id) return order;
  const db = createAdminClient();
  const { data: customer, error } = await db.from("customers").select("name,email,cpf_cnpj").eq("id", order.customer_id).single();
  if (error || !customer?.email?.trim()) throw new Error("Preencha seu e-mail em Meus dados para gerar o Pix.");
  const { data: claim, error: claimError } = await db.rpc("claim_envelope_pix", { p_order: order.id });
  if (claimError) throw claimError;
  if (!claim) return getEnvelopeOrder(order.id, order.customer_id);
  const [firstName, ...rest] = (customer.name || "Cliente").trim().split(/\s+/);
  const document = (customer.cpf_cnpj ?? "").replace(/\D/g, "");
  const payment = await createPixOrder({ amount: order.amount_cents / 100,
    description: `${order.kind === "freight" ? "Frete dos pacotinhos" : "Pacotinhos dos Caras"} · ${order.code}`,
    externalReference: order.external_reference, payerEmail: customer.email.trim(), payerFirstName: firstName, payerLastName: rest.join(" ") || undefined,
    identification: [11, 14].includes(document.length) ? { type: document.length === 11 ? "CPF" : "CNPJ", number: document } : undefined,
  }, { waitForQr: false, signal });
  if (Math.round(payment.amount * 100) !== order.amount_cents) throw new Error("Valor divergente no Pix dos pacotinhos.");
  const result = await db.from("envelope_orders").update({ mp_order_id: payment.orderId, qr_code: payment.qrCode, qr_code_base64: payment.qrCodeBase64, ticket_url: payment.ticketUrl, expires_at: payment.dateOfExpiration })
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
  const { error } = await createAdminClient().rpc("settle_envelope_payment", {
    p_reference: payment.externalReference, p_mp_id: payment.id, p_amount: payment.amount, p_status: status, p_paid_at: payment.dateApproved,
  });
  if (error) throw error;
}
export async function syncEnvelopeOrder(order: EnvelopeOrder, signal?: AbortSignal) {
  if (!order.mp_order_id) return;
  const payment = await getOrder(order.mp_order_id, signal);
  if (!payment || payment.externalReference !== order.external_reference || Math.round(payment.amount * 100) !== order.amount_cents) throw new Error("Pagamento não localizado ou divergente.");
  const qr = qrFrom(payment.raw);
  const { error } = await createAdminClient().from("envelope_orders").update({
    ...(qr.qrCode ? { qr_code: qr.qrCode, qr_code_base64: qr.qrCodeBase64 } : {}),
    ...(qr.ticketUrl ? { ticket_url: qr.ticketUrl } : {}),
  }).eq("id", order.id).eq("mp_order_id", payment.id);
  if (error) throw error;
  await settleEnvelopePayment(payment);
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
  return { enabled: access.sales_enabled, pilot: access.pilot_only, catalog: catalog.data.filter(pack => !pack.pilot_only || pilot),
    orders:orders.items, ordersTotal:orders.total, units:[...ready,...collection.items],
    collectionTotal:collection.total, hasShipping:ready.some(unit => !unit.order?.admin_grant_batch) || (shipping.count ?? 0) > 0, freight: freight.data, freights, checkoutFreight: freights[freightDays.indexOf(checkoutDay)] };
}
const unitSelect = "*,order:envelope_orders(id,code,catalog_id,snapshot,amount_cents,quantity,status,admin_grant_batch,grant_logistics:logistics_pending!envelope_orders_grant_logistics_id_fkey(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))),logistics:logistics_pending(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))";
// Pacote prêmio: a separação é o PEN replacement vinculado à concessão.
function normalizeUnits(units: EnvelopeUnit[]): EnvelopeUnit[] {
  return units.map(unit => ({ ...unit,
    logistics: unit.logistics ?? unit.order?.grant_logistics ?? null }));
}
export async function loadEnvelopeUnits(customerId: string, ids: string[]): Promise<EnvelopeUnit[]> {
  const {data,error} = await createAdminClient().from("envelope_units").select(unitSelect).eq("customer_id",customerId).in("id",ids);
  if (error) throw error;
  return normalizeUnits(data as unknown as EnvelopeUnit[]);
}
export async function loadEnvelopeOrdersPage(customerId: string, offset: number) {
  const {data,error,count} = await createAdminClient().from("envelope_orders").select("*",{count:"exact"})
    .eq("customer_id",customerId).is("admin_grant_batch",null).order("created_at",{ascending:false}).order("id").range(offset,offset+19);
  if (error) throw error;
  return {items:data as EnvelopeOrder[],total:count ?? 0};
}
export async function loadEnvelopeCollectionPage(customerId: string, offset: number, search = "", collection: EnvelopeCollection = "all") {
  if (!isEnvelopeCollection(collection)) throw new Error("Coleção inválida.");
  if (collection === "natal") {
    const { data: allowed, error } = await createAdminClient().rpc("envelope_catalog_customer_access", { p_customer: customerId, p_catalog: collection });
    if (error) throw error;
    if (!allowed) throw new Error("Coleção disponível somente para as contas autorizadas.");
  }
  const columns = collection !== "all" && collection !== "live"
    ? unitSelect.replace("order:envelope_orders(", "order:envelope_orders!inner(") : unitSelect;
  let query = createAdminClient().from("envelope_units").select(columns,{count:"exact"})
    .eq("customer_id",customerId).not("opened_at","is",null);
  if (collection === "live") query = query.is("order_id", null);
  else if (collection !== "all") query = query.eq("order.catalog_id", collection);
  const term = search.replace(/[%_,().]/g, " ").trim();
  if (term) query = query.or(`player.ilike.%${term}%,rarity.ilike.%${term}%`);
  const {data,error,count} = await query.order("opened_at",{ascending:false}).order("id").range(offset,offset+23);
  if (error) throw error;
  return {items:normalizeUnits(data as unknown as EnvelopeUnit[]),total:count ?? 0};
}

export async function reconcileEnvelopePayments(budget = 10000) {
  const db = createAdminClient(), start = Date.now(); let checked = 0, failed = 0;
  const { data, error } = await db.from("envelope_orders").select("*").in("status", ["creating", "pending", "review"]).order("created_at").limit(20);
  if (error) throw error;
  for (const row of data ?? []) {
    if (Date.now() - start > budget - 1500) break;
    try { const signal = AbortSignal.timeout(Math.max(500, Math.min(7000, budget - (Date.now() - start)))); const order = await ensureEnvelopePix(row as EnvelopeOrder, signal); await syncEnvelopeOrder(order, signal); checked++; }
    catch { failed++; }
  }
  return { checked, failed };
}
