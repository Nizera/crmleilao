import "server-only";
import { requireEnvelopeAccess } from "@/lib/envelope-access-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPixOrder, getOrder, qrFrom, targetChargeStatus, type MpOrder } from "@/lib/mercadopago";
import { nextShippingDate } from "@/lib/lots";
import { spToday } from "@/lib/dates";
import type { EnvelopeOrder, EnvelopePanelState, EnvelopeUnit } from "@/lib/envelopes";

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
  const [settings, catalog, freight] = await Promise.all([
    db.from("envelope_settings").select("enabled").eq("id", true).single(),
    db.from("envelope_catalog").select("*").eq("active", true).order("price_cents", { ascending: false }),
    db.rpc("envelope_freight_quote", { p_customer: customerId, p_day: nextShippingDate(spToday()) }),
  ]);
  if (settings.error || catalog.error || freight.error) throw new Error("Não foi possível carregar os pacotinhos. Confira a instalação do módulo.");
  const orders: EnvelopeOrder[] = [], units: EnvelopeUnit[] = [];
  // Paginate so opening history is not silently truncated at the PostgREST limit.
  for (let from = 0; ; from += 500) {
    const result = await db.from("envelope_orders").select("*").eq("customer_id", customerId).order("created_at", { ascending: false }).order("id").range(from, from + 499);
    if (result.error) throw result.error;
    orders.push(...result.data as EnvelopeOrder[]);
    if (result.data.length < 500) break;
  }
  for (let from = 0; ; from += 500) {
    const result = await db.from("envelope_units").select("*,order:envelope_orders(*),logistics:logistics_pending(moved_at,shipment_id,shipping_date,cancelled_at,shipment:shipments(status,tracking_code))")
      .eq("customer_id", customerId).order("created_at", { ascending: false }).order("id").range(from, from + 499);
    if (result.error) throw result.error;
    units.push(...result.data as unknown as EnvelopeUnit[]);
    if (result.data.length < 500) break;
  }
  return { enabled: access.sales_enabled, pilot: access.pilot_only, catalog: catalog.data, orders, units, freight: freight.data };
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
