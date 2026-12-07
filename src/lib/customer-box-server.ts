import "server-only";

import { requireCustomer } from "@/lib/dal";
import { createAdminClient } from "@/lib/supabase/admin";

export type BoxItem = {
  id: string;
  title: string;
  code: string;
  quantity: number;
  kind: string;
  date: string | null;
  separated: boolean;
  href?: string;
  shipmentId: string | null;
};
export type BoxShipment = {
  id: string;
  code: string;
  batch_date: string;
  status: string;
  tracking_code: string | null;
  tracking_url: string | null;
};

// Unique foreign keys embed a single object (or null); older schemas may return arrays.
function relationRows<T>(value: T | T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

// Read every page in a stable order so older purchases never disappear at the API row limit.
async function readPages<T>(query: (from: number, to: number) => PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
}>): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await query(offset, offset + 499);
    if (error) throw new Error("Não foi possível carregar sua caixa. Atualize a página.");
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < 500) return rows;
  }
}

export async function getCustomerBox() {
  // The authenticated customer's ID is resolved here, never accepted from the browser.
  const { customer } = await requireCustomer();
  const db = createAdminClient();
  const [lots, logistics, orders, shipments] = await Promise.all([
    readPages((from, to) => db.from("lots")
      .select("id,code,title,status,shipping_date,moved_at,links:shipment_lots(shipment_id)")
      .eq("customer_id", customer.id).in("status", ["paid", "shipped", "delivered"])
      .order("id").range(from, to)),
    readPages((from, to) => db.from("logistics_pending")
      .select("id,code,title,quantity,source_kind,shipping_date,moved_at,shipment_id,awards:raffle_awards(order:raffle_orders(status))")
      .eq("customer_id", customer.id).is("cancelled_at", null)
      .order("id").range(from, to)),
    readPages((from, to) => db.from("store_orders")
      .select("id,code,created_at,boxed_at,shipment_id,shipping_date,fulfillment_status,items:store_order_items(id,name,quantity,delivery_kind)")
      .eq("customer_id", customer.id).eq("payment_status", "paid")
      .order("id").range(from, to)),
    readPages((from, to) => db.from("shipments")
      .select("id,code,batch_date,status,tracking_code,tracking_url")
      .eq("customer_id", customer.id).neq("status", "cancelled")
      .order("id").range(from, to)),
  ]);
  const activeShipments = new Map(shipments.map(shipment => [shipment.id, shipment]));
  const items: BoxItem[] = [];
  for (const lot of lots) {
    const shipmentId = lot.links.find(link => activeShipments.has(link.shipment_id))?.shipment_id ?? null;
    // Legacy shipped lots without a package stay in Lotes and Histórico.
    if (!shipmentId && lot.status !== "paid") continue;
    items.push({ id: lot.id, code: lot.code, title: lot.title, quantity: 1,
      kind: "Leilão", date: lot.shipping_date, separated: Boolean(lot.moved_at),
      href: `/painel/lotes/${lot.code}`, shipmentId });
  }
  for (const issue of logistics) {
    // A materialized prize can later enter payment review or be refunded.
    if (issue.source_kind === "raffle" && !relationRows(issue.awards).some(award => {
      const order = Array.isArray(award.order) ? award.order[0] : award.order;
      return order?.status === "paid";
    })) continue;
    items.push({ id: issue.id, code: issue.code, title: issue.title, quantity: issue.quantity,
      kind: issue.source_kind === "raffle" ? "Prêmio de rifa" : issue.source_kind === "envelope" ? "Pacotinho" : "Reposição",
      date: issue.shipping_date, separated: Boolean(issue.moved_at),
      shipmentId: issue.shipment_id && activeShipments.has(issue.shipment_id) ? issue.shipment_id : null });
  }
  for (const order of orders) {
    const shipmentId = order.shipment_id && activeShipments.has(order.shipment_id) ? order.shipment_id : null;
    if (!shipmentId && order.fulfillment_status === "fulfilled") continue;
    for (const item of order.items.filter(item => item.delivery_kind === "physical")) {
      items.push({ id: item.id, code: order.code, title: item.name, quantity: item.quantity,
        kind: "Loja", date: order.shipping_date ?? null, separated: Boolean(order.boxed_at),
        href: "/painel/loja?tab=orders", shipmentId });
    }
  }
  const publicShipments: BoxShipment[] = shipments.map(shipment => {
    let trackingUrl: string | null = null;
    try {
      const parsed = new URL(shipment.tracking_url ?? "");
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) trackingUrl = parsed.href;
    } catch { /* A missing or malformed tracking URL is displayed as plain tracking code. */ }
    return {
      id: shipment.id, code: shipment.code, batch_date: shipment.batch_date,
      status: shipment.status, tracking_code: shipment.tracking_code, tracking_url: trackingUrl,
    };
  });
  return { items, shipments: publicShipments };
}
