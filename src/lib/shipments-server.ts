import { collectShipmentQueueRows, mapWithConcurrency } from "@/lib/shipment-queue-pages";
import "server-only";
import { superfreteOrderPrice } from "@/lib/shipment-price";
import { parseShipmentValue, shipmentValues } from "@/lib/shipment-values";
import {listStoreShippingOrders,storeDeclaredTotal} from "@/lib/store-shipping";
import { listLogisticsShippingItems } from "@/lib/logistics-shipping";
import { logisticsDeclaredTotal, shipmentContentSnapshot } from "@/lib/shipment-content";

import {
  cancelOrder,
  checkoutOrders,
  createCart,
  createWebhookApp,
  fallbackTrackingUrl,
  getOrderInfo,
  normalizeSfStatus,
  sfConfigured,
  sfWebhookUrl,
  sfServiceLabel,
  tagPrintUrl,
  type SfOrderInfo,
  type SfParty,
  type SfProduct,
  type SfVolume,
} from "@/lib/superfrete";
import type {
  Shipment,
  ShipmentStatus,
  ShipmentVolume,
} from "@/lib/shipments";
import { spToday } from "@/lib/dates";
import { recipientIssues } from "@/lib/shipment-readiness";
import {freightPeriodForShippingDate} from "@/lib/freight";
import { nextShippingDate } from "@/lib/lots";
import { notifyCustomer } from "@/lib/notifications-server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Núcleo dos envios SuperFrete (F4) — server-only.
 * Tudo aqui usa service role: as actions validam os guards (admin) antes e o
 * webhook não tem sessão.
 */

/** Colunas comuns de listagem e detalhe (o detalhe soma o histórico `events`). */
const SHIPMENT_BASE_COLUMNS = [
  "id, code, customer_id, batch_date, status, delivery_method, delivery_note, service_id, service_name, carrier,",
  "price, original_price, price_baseline_legacy, price_change_count, price_changed_at, price_checked_at, price_difference, discount, delivery_time, insurance_value, volume, address, sf_order_id,",
  "tracking_code, tracking_url, label_print_url, paid_at, posted_at, delivered_at, notice_sent_at,",
  "cancelled_at, cancellation_origin, cancellation_reason, created_by, created_at, updated_at, freight_payer,",
  "customer:customers(id, name, phone_e164)",
].join(" ");

/** Listagem/fila: sem `events` (JSONB de até 50 entradas por linha). */
export const SHIPMENT_COLUMNS = SHIPMENT_BASE_COLUMNS;

/** Webhook: precisa do `events` para anexar o próximo evento. */
export const SHIPMENT_DETAIL_COLUMNS = `${SHIPMENT_BASE_COLUMNS}, events`;

export type TransitionResult = { ok: boolean; reason?: string };

/**
 * Divide em pedaços para `.in()`: a query string cresce com o número de ids e
 * o PostgREST/edge tem limite de URL.
 */
function chunk<T>(items: T[], size: number): T[][] {
  if (items.length === 0) return [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Histórico de eventos do webhook guardado em `events` (depuração). */
type ShipmentEvent = { event: string; received_at: string; detail?: unknown };

/* -------------------------------------------------------------------------- */
/*  Consultas básicas                                                          */
/* -------------------------------------------------------------------------- */

/** Liga os lotes (via shipment_lots) a cada envio da lista. */
export async function attachLots<T extends { id: string; lots?: unknown }>(
  rows: T[],
): Promise<(T & { lots: { id: string; code: string; title: string; auction_date: string }[] })[]> {
  if (rows.length === 0) return rows as never;

  const admin = createAdminClient();

  // Pedacos de 200: `.in()` com todos os ids da página estoura o limite de
  // URL quando o histórico cresce (ver `chunk`).
  const resultsPromise = mapWithConcurrency(chunk(rows.map((row) => row.id), 200), 4, async (piece) =>
    admin
      .from("shipment_lots")
      .select("shipment_id, lots(id, code, title, auction_date)")
      .in("shipment_id", piece),
  );

  type LinkRow = {
    shipment_id: string;
    lots: { id: string; code: string; title: string; auction_date: string } | null;
  };
  const attachChunksPromise = mapWithConcurrency(chunk(rows.map(row => row.id), 200), 4, async piece => {
    const [issuesResult, storeResult] = await Promise.all([
      admin.from("logistics_pending").select("id,code,title,quantity,shipment_id").in("shipment_id", piece),
      admin.from('store_orders').select('id,code,shipment_id,items:store_order_items(name,quantity,delivery_kind)').in('shipment_id',piece),
    ]);
    if (issuesResult.error) throw new Error("Não foi possível carregar as reposições incluídas no envio.");
    if (storeResult.error) throw new Error('Não foi possível carregar os produtos da loja no envio.');
    return { issues: issuesResult.data ?? [], orders: storeResult.data ?? [] };
  });
  const [results, attachChunks] = await Promise.all([resultsPromise, attachChunksPromise]);
  const byShipment = new Map<string, { id: string; code: string; title: string; auction_date: string }[]>();
  for (const result of results) {
    if (result.error) {
      throw new Error(`Falha ao listar lotes do envio: ${result.error.message}`);
    }
    for (const link of (result.data ?? []) as unknown as LinkRow[]) {
      if (!link.lots) continue;
      const list = byShipment.get(link.shipment_id) ?? [];
      list.push(link.lots);
      byShipment.set(link.shipment_id, list);
    }
  }

  const storeByShipment = new Map<string, NonNullable<Shipment['storeOrders']>>();
  const logisticsByShipment = new Map<string, NonNullable<Shipment['logisticsPending']>>();
  for (const { issues, orders } of attachChunks) {
    for (const issue of issues) logisticsByShipment.set(issue.shipment_id, [...(logisticsByShipment.get(issue.shipment_id) ?? []), issue]);
    for (const order of orders) storeByShipment.set(order.shipment_id,[...(storeByShipment.get(order.shipment_id) ?? []),order]);
  }
  return rows.map((row) => ({
    ...row,
    lots: byShipment.get(row.id) ?? [],
    storeOrders: storeByShipment.get(row.id) ?? [],
    logisticsPending: logisticsByShipment.get(row.id) ?? [],
  })) as never;
}

export async function getShipmentById(id: string): Promise<Shipment | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("shipments")
    .select(SHIPMENT_COLUMNS)
    .eq("id", id)
    .maybeSingle();

  if (error) throw new Error(`Falha ao carregar envio: ${error.message}`);
  if (!data) return null;

  const [withLots] = await attachLots([data as unknown as Shipment]);
  return withLots ?? null;
}

export async function getShipmentBySfId(
  sfOrderId: string,
): Promise<Shipment | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("shipments")
    .select(SHIPMENT_DETAIL_COLUMNS)
    .eq("sf_order_id", sfOrderId)
    .maybeSingle();

  if (error) throw new Error(`Falha ao carregar envio: ${error.message}`);
  return (data as unknown as Shipment) ?? null;
}

export type EligibleShipmentLot = {
  id: string;
  code: string;
  title: string;
  arremate_value: number;
  shipping_date: string | null;
  auction_date: string;
  /** Peso/medidas/caixa dos itens do catálogo que compõem o lote (se cadastrados). */
  packaging?: import("@/lib/shipments").CatalogPackaging[];
};

/** Lotes `paid` do cliente que ainda não estão em nenhum envio ativo. */
export async function listEligibleShipmentLots(
  customerId: string,
  day?:string,
): Promise<EligibleShipmentLot[]> {
  const admin = createAdminClient();

  const { data: lots, error } = await admin
    .from("lots")
    .select("id, code, title, arremate_value, shipping_date, auction_date, status")
    .eq("customer_id", customerId)
    .eq("status", "paid")
    .order("auction_date", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) throw new Error(`Falha ao listar lotes: ${error.message}`);
  if (!lots || lots.length === 0) return [];

  // Só os vínculos destes lotes: nada de varrer a tabela inteira de envios
  // (nem um `.in()` com todos os ids ativos, que cresce sem limite). O
  // `!inner` + filtro qualificado mantém só os envios não cancelados.
  const busy = new Set<string>();
  for (const piece of chunk(lots.map((lot) => lot.id), 200)) {
    const { data: links, error: linksError } = await admin
      .from("shipment_lots")
      .select("lot_id, shipment:shipments!inner(id)")
      .in("lot_id", piece)
      .neq("shipment.status", "cancelled");
    if (linksError) {
      throw new Error(`Falha ao listar vínculos: ${linksError.message}`);
    }
    for (const link of links ?? []) busy.add(link.lot_id);
  }

  const eligible = (lots as EligibleShipmentLot[]).filter((lot) => !busy.has(lot.id)&&(!day||!lot.shipping_date||lot.shipping_date<=day));
  // Embalagem pré-cadastrada: lote programado -> catalogo_ids -> peso/caixa.
  try {
    const { data: programLots } = await admin.from("auction_program_lots")
      .select("crm_lot_id,catalogo_ids").in("crm_lot_id", eligible.map(l => l.id));
    const idsByLot = new Map<string, string[]>();
    const allIds = new Set<string>();
    for (const row of programLots ?? []) {
      const ids = (row.catalogo_ids as string[] | null) ?? [];
      if (row.crm_lot_id && ids.length) { idsByLot.set(row.crm_lot_id, ids); ids.forEach(id => allIds.add(id)); }
    }
    if (allIds.size) {
      const { data: items } = await admin.from("catalogo_figurinhas")
        .select("id,peso_kg,altura_cm,largura_cm,comprimento_cm,caixa_indicada").in("id", [...allIds]);
      const byId = new Map((items ?? []).map(i => [i.id as string, i]));
      for (const lot of eligible) {
        const packaging = (idsByLot.get(lot.id) ?? []).map(id => byId.get(id)).filter(Boolean)
          .map(i => ({ peso_kg: i!.peso_kg as number | null, altura_cm: i!.altura_cm as number | null,
            largura_cm: i!.largura_cm as number | null, comprimento_cm: i!.comprimento_cm as number | null,
            caixa_indicada: i!.caixa_indicada as string | null }));
        if (packaging.length) lot.packaging = packaging;
      }
    }
  } catch { /* sem embalagem cadastrada, a tela mantém o padrão manual */ }
  return eligible;
}

/* -------------------------------------------------------------------------- */
/*  Fila de envios (por cliente e período)                                     */
/* -------------------------------------------------------------------------- */

export type ShipmentQueueLot = {
  voucher_amount?: number;
  id: string;
  code: string;
  title: string;
  arremate_value: number;
  status: "pending_payment" | "paid" | "shipped" | "delivered" | "cancelled";
  shipping_date: string | null;
  auction_date: string;
};

export type ShipmentFreightStatus = "paid" | "company" | "awaiting" | "due" | "none";

export type ShipmentQueueRow = {
  recipientIssues?: string[];
  labelOnly?: boolean;
  customerId: string;
  name: string | null;
  phone_e164: string;
  lots: ShipmentQueueLot[];
  paidTotal: number;
  unpaidTotal: number;
  blockingUnpaidTotal?: number;
  blockingUnpaidCount?: number;
  shippingDate: string | null;
  pendingShipment: Shipment | null;
  freightStatus: ShipmentFreightStatus;
  hasActiveCharge: boolean;
  storeOrderCount?:number;
  raffleAwardCount?:number;
  envelopeItemCount?:number;
  companyFreight?:boolean;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Teto de lotes lidos por período na fila: o agrupamento é em memória e o
 *  período sem limite faria a tela crescer junto com o histórico. */
const QUEUE_LOTS_CAP = 1000;

/**
 * Próximo dia de envio: a menor `shipping_date` (>= hoje) entre lotes pagos.
 * Sem nenhum lote pago aguardando, cai na próxima terça a partir de hoje.
 * É o padrão do filtro da tela Envios.
 */
export async function nextShipmentDate(): Promise<string> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("lots")
    .select("shipping_date")
    .eq("status", "paid")
    .gte("shipping_date", spToday())
    .order("shipping_date", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(`Falha ao buscar o próximo envio: ${error.message}`);
  }
  const upcoming = (data as { shipping_date?: string | null } | null)
    ?.shipping_date;
  return upcoming || nextShippingDate(spToday());
}

/**
 * Fila de trabalho da tela Envios: uma linha por cliente que arrematou no
 * período, com lotes pagos e não pagos, e o envio ainda não concluído (se
 * houver). O período é por `shipping_date` — a data em que o lote deve sair.
 * `truncated` avisa quando o período passou do teto de lotes lidos.
 */
export async function listShipmentQueue(params: {
  periodFrom?: string | null;
  periodTo?: string | null;
  q?: string;
}): Promise<{ rows: ShipmentQueueRow[]; truncated: boolean }> {
  const admin = createAdminClient();

  let query = admin
    .from("lots")
    .select(
      "id, code, title, arremate_value, voucher_amount, status, shipping_date, auction_date, customer_id, customers(id, name, phone_e164)",
    )
    .in("status", ["paid", "pending_payment"])
    .order("shipping_date", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (params.periodFrom) query = query.gte("shipping_date", params.periodFrom);
  if (params.periodTo) query = query.lte("shipping_date", params.periodTo);

  const allForDay = !!params.periodFrom && params.periodFrom === params.periodTo;
  const lotsPromise = collectShipmentQueueRows((from, to) => query.range(from, to), allForDay);

  const storeDate=nextShippingDate(spToday());
  // Sem corte de data: pedido antigo pago e nao despachado entra na proxima
  // saida. O !inner so evita transferir pedidos sem item fisico, que o filtro
  // em memoria abaixo ja descartava (mesmo conjunto final).
  const storeQuery=admin.from('store_orders').select('id,customer_id,shipping_date,items:store_order_items!inner(delivery_kind),customers(id,name,phone_e164)').eq('payment_status','paid').neq('fulfillment_status','fulfilled').is('shipment_id',null).eq('items.delivery_kind','physical').order('created_at').order('id');
  const storePromise=collectShipmentQueueRows((from,to)=>storeQuery.range(from,to),allForDay);
  let prizeQuery=admin.from('logistics_pending').select('id,customer_id,shipping_date,source_kind,customers(id,name,phone_e164)').in('source_kind',['raffle','envelope']).is('cancelled_at',null).is('shipment_id',null).order('shipping_date').order('id');
  // Prêmio atrasado continua na fila da próxima saída, como no relatório.
  if(params.periodFrom)prizeQuery=prizeQuery.gte('shipping_date',params.periodFrom);
  if(params.periodTo)prizeQuery=prizeQuery.lte('shipping_date',params.periodTo);
  const [lots, storeData, prizeRows]=await Promise.all([lotsPromise, storePromise, collectShipmentQueueRows((from,to)=>prizeQuery.range(from,to),allForDay)]);
  const storeResult={data:storeData};
  const rows = (lots ?? []) as unknown as {
    id: string;
    code: string;
    title: string;
    arremate_value: number;
    voucher_amount?: number;
    status: ShipmentQueueLot["status"];
    shipping_date: string | null;
    auction_date: string;
    customer_id: string;
    customers: {
      id: string;
      name: string | null;
      phone_e164: string;
    } | null;
  }[];

  // Pedido adiado só entra na fila da sua data (ou da próxima saída após ela);
  // sem data explícita, pedido antigo continua entrando na próxima saída.
  const storeCustomers=(storeResult.data??[]).filter(o=>{
    if(!o.items.some(i=>i.delivery_kind==='physical'))return false;
    const effective=(o as {shipping_date?:string|null}).shipping_date??storeDate;
    if(params.periodTo&&effective>params.periodTo)return false;
    if(params.periodFrom&&effective<params.periodFrom&&params.periodFrom>storeDate)return false;
    return true;
  });
  const prizeCustomers=allForDay?prizeRows:prizeRows.slice(0,QUEUE_LOTS_CAP);
  const truncated = !allForDay && (rows.length > QUEUE_LOTS_CAP || storeResult.data.length>QUEUE_LOTS_CAP || prizeRows.length>QUEUE_LOTS_CAP);
  if (!allForDay && rows.length > QUEUE_LOTS_CAP) rows.length = QUEUE_LOTS_CAP;

  if (rows.length === 0 && !storeCustomers.length && !prizeCustomers.length) return { rows: [], truncated };

  const customerIds = [...new Set([...rows.map(row => row.customer_id),...storeCustomers.map(row=>row.customer_id),...prizeCustomers.map(row=>row.customer_id)])];
  const unpaidByCustomer = new Map<string, number>();
  const unpaidCountByCustomer = new Map<string, number>();
  const customersWithOpenCharges = new Set<string>();
  const freightStates = new Map<string, ShipmentFreightStatus>();
  const recipientWarnings = new Map<string, string[]>();
  const scopeDay=params.periodTo??params.periodFrom??storeDate;
  // Conferências independentes em paralelo: cadastro/pagamentos/frete,
  // frete dos pacotinhos e vínculos de etiquetas não dependem entre si.
  const customerChecks = mapWithConcurrency(chunk(customerIds, 100), 2, async customerChunk => {
    const [pending, charges, freight, recipients] = await Promise.all([
      admin.from("lots").select("customer_id,arremate_value,charge_id").in("customer_id", customerChunk).eq("status", "pending_payment").eq("shipping_date",scopeDay),
      admin.from("charges").select("id,customer_id,status,expires_at,freight_period,freight_amount").in("customer_id", customerChunk).in("status", ["pending", "in_process"]),
      admin.rpc("shipping_freight_states", { p_customers: customerChunk, p_day: scopeDay }),
      admin.from("customers").select("id,name,email,cpf_cnpj,address_cep,address_street,address_district,address_city,address_state").in("id",customerChunk),
    ]);
    if (pending.error || charges.error || freight.error || recipients.error) throw new Error("Não foi possível conferir cadastro, pagamentos e fretes da fila.");
    for (const customer of recipients.data ?? []) recipientWarnings.set(customer.id, recipientIssues(customer));
    for (const row of pending.data ?? []) {
      unpaidByCustomer.set(row.customer_id, round2((unpaidByCustomer.get(row.customer_id) ?? 0) + Number(row.arremate_value)));
      unpaidCountByCustomer.set(row.customer_id, (unpaidCountByCustomer.get(row.customer_id) ?? 0) + 1);
    }
    const scopedChargeIds=new Set((pending.data??[]).map(l=>l.charge_id).filter(Boolean));
    // O prazo local não confirma cancelamento no provedor. Igual à validação de emissão.
    for (const row of charges.data ?? []) if (scopedChargeIds.has(row.id)||(Number(row.freight_amount)>0&&row.freight_period===freightPeriodForShippingDate(scopeDay))) customersWithOpenCharges.add(row.customer_id);
    for (const row of freight.data ?? []) freightStates.set(row.customer_id, row.status as ShipmentFreightStatus);
  });

  const envelopeCustomerIds = [...new Set(prizeCustomers.filter(p=>p.source_kind==='envelope').map(p=>p.customer_id))];
  const envelopeChecks = mapWithConcurrency(chunk(envelopeCustomerIds,100), 4, async ids => {
    // A conferência do frete dos pacotinhos refina o estado já lido de
    // shipping_freight_states; uma falha transitória do Supabase aqui não
    // pode derrubar a tela de Envios inteira. Tenta de novo e, se persistir,
    // registra o erro real e segue com o estado já conhecido.
    let result=await admin.rpc('envelope_shipping_queue_states',{p_customers:ids,p_day:scopeDay});
    for(let attempt=1;result.error&&attempt<3;attempt++){
      await new Promise(resolve=>setTimeout(resolve,attempt*400));
      result=await admin.rpc('envelope_shipping_queue_states',{p_customers:ids,p_day:scopeDay});
    }
    if(result.error){
      console.error('[envios] falha ao conferir o frete dos pacotinhos',result.error);
      return;
    }
    for(const row of result.data??[]) {
      const status=row.quote.status;
      if(status==='paid')freightStates.set(row.customer_id,'paid');
      else if(status==='company')freightStates.set(row.customer_id,'company');
      else if(status==='due')freightStates.set(row.customer_id,'due');
      else if(status==='awaiting'||status==='existing')freightStates.set(row.customer_id,'awaiting');
    }
  });
  const lotIds = rows.map((row) => row.id);
  const linksAndActive = (async () => {
  const linkChunks = await mapWithConcurrency(chunk(lotIds, 200), 4, async lotChunk => {
    const { data, error: linksError } = await admin
      .from("shipment_lots")
      .select("lot_id, shipment_id")
      .in("lot_id", lotChunk);
    if (linksError) {
      throw new Error(`Falha ao listar vínculos: ${linksError.message}`);
    }
    return (data ?? []) as unknown as { lot_id: string; shipment_id: string }[];
  });
  const links: { lot_id: string; shipment_id: string }[] = linkChunks.flat();

  const shipmentIds = [...new Set(links.map((link) => link.shipment_id))];

  const activeChunks = await mapWithConcurrency(chunk(shipmentIds, 200), 4, async idChunk => {
    const { data: active, error: activeError } = await admin
      .from("shipments")
      .select(SHIPMENT_COLUMNS)
      .in("id", idChunk)
      .neq("status", "cancelled");
    if (activeError) {
      throw new Error(`Falha ao listar envios: ${activeError.message}`);
    }
    return (active ?? []) as unknown as Shipment[];
  });
  const activeRows: Shipment[] = activeChunks.flat();
  return { links, activeRows };
  })();
  const [, , { links, activeRows }] = await Promise.all([customerChecks, envelopeChecks, linksAndActive]);

  const lotToShipment = new Map<string, Shipment>();
  if (activeRows.length > 0) {
    const byId = new Map(activeRows.map((row) => [row.id, row]));
    for (const link of links) {
      const shipment = byId.get(link.shipment_id);
      if (shipment) lotToShipment.set(link.lot_id, shipment);
    }
  }

  const byCustomer = new Map<
    string,
    {
      name: string | null;
      phone_e164: string;
      lots: ShipmentQueueLot[];
      pendingShipment: Shipment | null;
    }
  >();

  for (const row of rows) {
    const linkedShipment = lotToShipment.get(row.id);
    if (linkedShipment && ((params.periodFrom && linkedShipment.batch_date < params.periodFrom) || (params.periodTo && linkedShipment.batch_date > params.periodTo))) continue;
    const customer = row.customers;
    if (!customer) continue;

    const entry = byCustomer.get(row.customer_id) ?? {
      name: customer.name,
      phone_e164: customer.phone_e164,
      lots: [],
      pendingShipment: null,
    };

    entry.lots.push({
      id: row.id,
      code: row.code,
      title: row.title,
      arremate_value: Number(row.arremate_value),
      voucher_amount: Number(row.voucher_amount ?? 0),
      status: row.status,
      shipping_date: row.shipping_date,
      auction_date: row.auction_date,
    });

    const shipment = lotToShipment.get(row.id);
    if (shipment && !entry.pendingShipment) entry.pendingShipment = shipment;

    byCustomer.set(row.customer_id, entry);
  }

  for(const row of storeCustomers){const customer=row.customers as unknown as {id:string;name:string|null;phone_e164:string}|null;if(!customer)continue;if(!byCustomer.has(customer.id))byCustomer.set(customer.id,{name:customer.name,phone_e164:customer.phone_e164,lots:[],pendingShipment:null});}
  for(const row of prizeCustomers){const customer=row.customers as unknown as {id:string;name:string|null;phone_e164:string}|null;if(!customer)continue;if(!byCustomer.has(customer.id))byCustomer.set(customer.id,{name:customer.name,phone_e164:customer.phone_e164,lots:[],pendingShipment:null});}
  const storeCountByCustomer=new Map<string,number>();for(const o of storeCustomers)storeCountByCustomer.set(o.customer_id,(storeCountByCustomer.get(o.customer_id)??0)+1);
  const raffleCountByCustomer=new Map<string,number>();const envelopeCountByCustomer=new Map<string,number>();
  for(const o of prizeCustomers){const map=o.source_kind==='raffle'?raffleCountByCustomer:envelopeCountByCustomer;map.set(o.customer_id,(map.get(o.customer_id)??0)+1);}
  const queue: ShipmentQueueRow[] = [];
  for (const [customerId, entry] of byCustomer) {
    const paidTotal = round2(
      entry.lots
        .filter((lot) => lot.status !== "pending_payment")
        .reduce((sum, lot) => sum + lot.arremate_value, 0),
    );
    const unpaidTotal = round2(entry.lots.filter(lot => lot.status === "pending_payment").reduce((sum, lot) => sum + lot.arremate_value, 0));

    queue.push({
      recipientIssues: recipientWarnings.get(customerId) ?? ["cadastro do destinatário indisponível"],
      customerId,
      name: entry.name,
      phone_e164: entry.phone_e164,
      lots: entry.lots,
      paidTotal,
      unpaidTotal,
      blockingUnpaidTotal: unpaidByCustomer.get(customerId) ?? 0,
      blockingUnpaidCount: unpaidCountByCustomer.get(customerId) ?? 0,
      shippingDate:
        entry.lots.find((lot) => lot.shipping_date)?.shipping_date ?? (storeCountByCustomer.has(customerId)?storeDate:params.periodTo??prizeCustomers.find(p=>p.customer_id===customerId)?.shipping_date??storeDate),
      pendingShipment: entry.pendingShipment,
      freightStatus: freightStates.get(customerId) ?? 'none',
      hasActiveCharge: customersWithOpenCharges.has(customerId),
      storeOrderCount:storeCountByCustomer.get(customerId)??0,
      raffleAwardCount:raffleCountByCustomer.get(customerId)??0,
      envelopeItemCount:envelopeCountByCustomer.get(customerId)??0,
      companyFreight:(freightStates.get(customerId)??'none')==='company'||((freightStates.get(customerId)??'none')==='none'&&(!envelopeCountByCustomer.has(customerId)||raffleCountByCustomer.has(customerId))&&!storeCountByCustomer.has(customerId)&&(entry.lots.length>0||raffleCountByCustomer.has(customerId)||envelopeCountByCustomer.has(customerId))&&entry.lots.every(l=>l.arremate_value===0&&!Number(l.voucher_amount))),
    });
  }

  const needle = params.q?.trim().toLowerCase() ?? "";
  if (!needle) return { rows: queue, truncated };

  const digits = needle.replace(/\D/g, "");
  return {
    rows: queue.filter((row) => {
      const name = row.name?.toLowerCase() ?? "";
      return name.includes(needle) || (digits.length >= 4 && row.phone_e164.includes(digits)) || row.pendingShipment?.tracking_code?.toLowerCase().includes(needle) || row.pendingShipment?.code.toLowerCase().includes(needle);
    }),
    truncated,
  };
}

/* -------------------------------------------------------------------------- */
/*  Origem e segredo do webhook                                                */
/* -------------------------------------------------------------------------- */

export type OriginAddress = {
  name: string;
  address: string;
  number: string;
  district: string;
  city: string;
  state_abbr: string;
  postal_code: string;
};

/** Endereço de origem completo, ou null se faltar algo (migração 0006/config). */
export async function getOrigin(): Promise<OriginAddress | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("app_settings")
    .select(
      "origin_name, origin_address, origin_number, origin_district, origin_city, origin_state, origin_cep",
    )
    .eq("id", true)
    .maybeSingle();

  if (!data) return null;

  const name = data.origin_name?.trim();
  const address = data.origin_address?.trim();
  const district = data.origin_district?.trim();
  const city = data.origin_city?.trim();
  const state = data.origin_state?.trim();
  const cep = data.origin_cep?.replace(/\D/g, "");

  if (!name || !address || !district || !city || !state || !cep) return null;
  if (cep.length !== 8 || state.length !== 2) return null;

  return {
    name,
    address,
    number: data.origin_number?.trim() || "S/N",
    district,
    city,
    state_abbr: state.toUpperCase(),
    postal_code: cep,
  };
}

/** secret_token do webhook SuperFrete (null = ainda não ativado). */
export async function getWebhookSecret(): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("app_secrets")
    .select("value")
    .eq("key", "superfrete_webhook_secret")
    .maybeSingle();
  return data?.value?.trim() || null;
}

/** Cadastra o webhook (uma vez) e grava o secret em `app_secrets`. */
export async function ensureSuperfreteWebhook(): Promise<{ created: boolean }> {
  const existing = await getWebhookSecret();
  if (existing) return { created: false };

  const { secretToken } = await createWebhookApp({
    name: "CarasLegendsCRM",
    url: sfWebhookUrl(),
  });

  const admin = createAdminClient();
  const { error } = await admin
    .from("app_secrets")
    .upsert(
      { key: "superfrete_webhook_secret", value: secretToken },
      { onConflict: "key" },
    );

  if (error) {
    throw new Error(
      `Webhook criado na SuperFrete, mas não foi possível gravar o segredo: ${error.message}. ` +
        "Aplique a migração 0009_security_hardening.sql e ative de novo.",
    );
  }

  return { created: true };
}

/* -------------------------------------------------------------------------- */
/*  Endereço do destinatário                                                   */
/* -------------------------------------------------------------------------- */

type CustomerRow = {
  id: string;
  name: string | null;
  email: string | null;
  cpf_cnpj: string | null;
  phone_e164: string;
  address_cep: string | null;
  address_street: string | null;
  address_number: string | null;
  address_complement: string | null;
  address_district: string | null;
  address_city: string | null;
  address_state: string | null;
};

/** Telefone só quando resultar em 11 dígitos (exigência de algumas transportadoras). */
function normalizePhone(phoneE164: string): string | null {
  let digits = phoneE164.replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length > 11) digits = digits.slice(2);
  return digits.length === 11 ? digits : null;
}

/** Campos obrigatórios do destinatário que faltam na ficha do cliente. */
export function missingRecipientFields(customer: CustomerRow): string[] {
  return recipientIssues(customer);
}

function buildRecipient(customer: CustomerRow): SfParty {
  const document = (customer.cpf_cnpj ?? "").replace(/\D/g, "");
  return {
    name: customer.name!.trim().slice(0, 50),
    address: customer.address_street!.trim().slice(0, 50),
    number: customer.address_number?.trim() || "S/N",
    complement: customer.address_complement?.trim() || undefined,
    district: customer.address_district!.trim().slice(0, 60),
    city: customer.address_city!.trim().slice(0, 50),
    state_abbr: customer.address_state!.trim().toUpperCase(),
    postal_code: customer.address_cep!.replace(/\D/g,""),
    email: customer.email!.trim(),
    phone: normalizePhone(customer.phone_e164),
    document,
  };
}

async function loadCustomer(customerId: string): Promise<CustomerRow> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("customers")
    .select(
      "id, name, email, cpf_cnpj, phone_e164, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state",
    )
    .eq("id", customerId)
    .maybeSingle();

  if (error) throw new Error(`Falha ao carregar cliente: ${error.message}`);
  if (!data) throw new Error("Cliente não encontrado.");
  return data as CustomerRow;
}

/* -------------------------------------------------------------------------- */
/*  Transições de status                                                       */
/* -------------------------------------------------------------------------- */

const STATUS_RANK: Record<ShipmentStatus, number> = {
  pending: 0,
  released: 1,
  posted: 2,
  delivered: 3,
  cancelled: -1,
};

/**
 * Aplica o status de forma monotônica e idempotente:
 *  - não retrocede (posted → released é ignorado);
 *  - cancelled só sai de pending/released (regra da SuperFrete);
 *  - `pending → released` marca os lotes etc. nos efeitos abaixo.
 */
async function applyStatusChange(
  shipment: Shipment,
  target: ShipmentStatus,
  patch: Record<string, unknown>,
): Promise<TransitionResult> {
  const current = shipment.status;
  const allowed =
    target === "cancelled"
      ? current === "pending" || current === "released"
      : current !== "cancelled" && STATUS_RANK[target] >= STATUS_RANK[current];

  if (!allowed) {
    return { ok: false, reason: `already_${current}` };
  }

  const admin = createAdminClient();
  const { data: updated, error } = await admin
    .from("shipments")
    .update({ ...patch, status: target })
    .eq("id", shipment.id)
    .eq("status", current)
    .select("id");

  if (error) throw new Error(`Falha ao atualizar envio: ${error.message}`);
  if (!updated || updated.length === 0) {
    return { ok: false, reason: "concurrent" };
  }

  if (target !== current) {
    await applyLotEffects(shipment.id, target);
  }

  // Sino do cliente na postagem e na entrega. O tracking
  // novo pode estar no patch (webhook) e ainda não no objeto local.
  if (target === "posted" || target === "delivered") {
    const tracking =
      (typeof patch.tracking_code === "string" ? patch.tracking_code : null) ??
      shipment.tracking_code;
    await notifyCustomer({
      customerId: shipment.customer_id,
      kind: `shipment_${target}`,
      title: target === "posted" ? "Envio postado" : "Envio entregue",
      body:
        target === "posted"
          ? `Seu envio ${shipment.code} foi postado${tracking ? ` — rastreio ${tracking}.` : "."}`
          : `O envio ${shipment.code} foi entregue.`,
      href: "/painel/envios",
      dedupeKey: `shipment_${target}:${shipment.id}`,
    });
  }

  return { ok: true };
}

/** Sincroniza o status dos lotes do pacote com o status do envio. */
async function applyLotEffects(
  shipmentId: string,
  target: ShipmentStatus,
): Promise<void> {
  const admin = createAdminClient();

  const { data: links, error } = await admin
    .from("shipment_lots")
    .select("lot_id")
    .eq("shipment_id", shipmentId);
  if (error) throw new Error(`Falha ao listar lotes do envio: ${error.message}`);
  const lotIds = (links ?? []).map((link) => link.lot_id);
  if (lotIds.length === 0) return;

  if (target === "posted") {
    const { error: lotsError } = await admin
      .from("lots")
      .update({ status: "shipped", shipped_at: new Date().toISOString() })
      .in("id", lotIds)
      .eq("status", "paid");
    if (lotsError) {
      throw new Error(`Falha ao marcar lotes como enviados: ${lotsError.message}`);
    }
  } else if (target === "delivered") {
    const { error: lotsError } = await admin
      .from("lots")
      .update({ status: "delivered" })
      .in("id", lotIds)
      .eq("status", "shipped");
    if (lotsError) {
      throw new Error(`Falha ao marcar lotes como entregues: ${lotsError.message}`);
    }
  } else if (target === "cancelled") {
    const { error: lotsError } = await admin
      .from("lots")
      .update({ status: "paid", shipped_at: null })
      .in("id", lotIds)
      .eq("status", "shipped");
    if (lotsError) {
      throw new Error(`Falha ao devolver os lotes: ${lotsError.message}`);
    }
  }
}

/** Guarda os dados da etiqueta vindos de order/info (status, PDF, rastreio). */
async function applyOrderInfo(
  shipment: Shipment,
  info: SfOrderInfo,
): Promise<TransitionResult> {
  const target = normalizeSfStatus(info.status);
  const patch: Record<string, unknown> = {
    ...(superfreteOrderPrice(info, shipment.price, shipment.original_price) != null ? { price: superfreteOrderPrice(info, shipment.price, shipment.original_price), price_checked_at: new Date().toISOString(), price_observation_source: "api" } : {}),
    discount: info.discount ?? shipment.discount,
    ...(info.service_id != null ? { service_id: info.service_id } : {}),
    ...(info.print?.url ? { label_print_url: info.print.url } : {}),
    ...(info.tracking
      ? {
          tracking_code: info.tracking,
          tracking_url: shipment.tracking_url || fallbackTrackingUrl(info.tracking),
        }
      : {}),
  };

  if (info.paid_at && !shipment.paid_at) patch.paid_at = info.paid_at;
  if (info.posted_at && !shipment.posted_at) patch.posted_at = info.posted_at;

  if (!target) {
    const admin = createAdminClient();
    const { error } = await admin
      .from("shipments")
      .update(patch)
      .eq("id", shipment.id);
    if (error) throw new Error(`Falha ao atualizar envio: ${error.message}`);
    return { ok: true };
  }

  if (target === "cancelled") {patch.cancelled_at = shipment.cancelled_at ?? new Date().toISOString();patch.cancellation_origin=shipment.cancellation_origin??"superfrete";}
  if (target === "posted" && !shipment.posted_at && !patch.posted_at) patch.posted_at = new Date().toISOString();
  if (target === "delivered" && !shipment.delivered_at) {
    patch.delivered_at = new Date().toISOString();
  }

  return applyStatusChange(shipment, target, patch);
}

/* -------------------------------------------------------------------------- */
/*  Ações de emissão                                                           */
/* -------------------------------------------------------------------------- */

export async function emitShipment(input:Parameters<typeof emitShipmentInternal>[0]):Promise<{shipment:Shipment;warning?:string}>{
 const db=createAdminClient();const token=crypto.randomUUID();
 const {data,error}=await db.rpc('claim_shipment_emission',{p_customer:input.customerId,p_token:token});
 if(error)throw new Error('Não foi possível reservar a emissão. Confira a migration 0039.');
 if(!data)throw new Error('Já há uma etiqueta sendo emitida para este cliente. Aguarde e atualize a lista.');
 try{return await emitShipmentInternal(input);}finally{await db.from('shipment_emission_leases').delete().eq('customer_id',input.customerId).eq('token',token);}
}

async function emitShipmentInternal(input: {
  customerId: string;
  lotIds: string[];
  serviceId: number;
  volume: ShipmentVolume;
  batchDate?: string | null;
  /** Seguro editável no form; null = soma dos lotes. */
  insuranceValue?: number | null;
  declaredValue?:unknown;
  createdBy: string | null;
}): Promise<{ shipment: Shipment; warning?: string }> {
  const admin = createAdminClient();

  const origin = await getOrigin();
  if (!origin) {
    throw new Error(
      "Endereço de origem incompleto. Preencha em Configuração → Endereço de origem (envios).",
    );
  }

  const customer = await loadCustomer(input.customerId);
  const missing = missingRecipientFields(customer);
  if (missing.length > 0) {
    throw new Error(
      `Faltam dados do destinatário: ${missing.join(", ")}. Preencha na ficha do cliente.`,
    );
  }

  const batchDate = input.batchDate ?? nextShippingDate(spToday());
  const eligible = await listEligibleShipmentLots(input.customerId,batchDate);
  const picked = eligible.filter((lot) => input.lotIds.includes(lot.id));

  if (new Set(input.lotIds).size !== input.lotIds.length || picked.length !== input.lotIds.length) {
    throw new Error("Revise os lotes selecionados; há itens inválidos ou indisponíveis.");
  }
  await assertShipmentPayments(input.customerId,batchDate);
  const {error: storeReadyError} = await admin.rpc('assert_store_shipping_ready', {p_customer:input.customerId,p_day:batchDate});
  if (storeReadyError) throw new Error(storeReadyError.message);

  const storeOrders=await listStoreShippingOrders(input.customerId,batchDate);
  const logistics = await listLogisticsShippingItems(input.customerId,batchDate);
  const logisticsSubtotal = logisticsDeclaredTotal(logistics);
  if(!picked.length && !storeOrders.length && !logistics.some(i=>['raffle','envelope','replacement'].includes(i.source_kind)))throw new Error('Nenhum lote, produto ou prêmio disponível para envio.');
  const storeSubtotal=storeDeclaredTotal(storeOrders);
  const lotSubtotal = round2(
    picked.reduce((sum, lot) => sum + Number(lot.arremate_value), 0),
  );
  const {declaredValue,insuranceValue}=shipmentValues(lotSubtotal+storeSubtotal+logisticsSubtotal,input.declaredValue,input.insuranceValue);
  const manualDeclaration=parseShipmentValue(input.declaredValue)>0;

  // Declaração de conteúdo: um item "Documento" pelo subtotal dos lotes.
  const automaticProducts: SfProduct[] = lotSubtotal>0 ? [
    {
      name: "Documento",
      quantity: 1,
      unitary_value: lotSubtotal,
    },
  ] : [];
  if(storeSubtotal>0)automaticProducts.push({name:"Colecionáveis da loja",quantity:1,unitary_value:storeSubtotal});
  if(logisticsSubtotal>0)automaticProducts.push({name:"Prêmios de rifa",quantity:1,unitary_value:logisticsSubtotal});

  const products: SfProduct[]=manualDeclaration?[{name:"Documento",quantity:1,unitary_value:declaredValue}]:automaticProducts;
  const expectedContent=shipmentContentSnapshot(picked,storeOrders,logistics,manualDeclaration?declaredValue:0);
  const {error:preflightError}=await admin.rpc('validate_shipment_draft',{p_customer:input.customerId,p_day:batchDate,p_expected:expectedContent});
  if(preflightError)throw new Error(preflightError.code==='PGRST202'?'Aplique a migration 0077 para atualizar a validação dos envios.':preflightError.message);

  // 1) Etiqueta na SuperFrete (status pending).
  const cart = await createCart({
    from: origin,
    to: buildRecipient(customer),
    service: input.serviceId,
    products,
    volume: input.volume as SfVolume,
    insuranceValue,
  });

  // 2) Registro local. Se falhar, cancela a etiqueta órfã (best effort).
  const { data: inserted, error: insertError } = await admin
    .from("shipments")
    .insert({
      customer_id: input.customerId,
      batch_date: batchDate,
      status: "pending",
      service_id: input.serviceId,
      service_name: sfServiceLabel(input.serviceId),
      carrier: null,
      price: cart.price,
      insurance_value: insuranceValue,
      events:[{event:"declaration",received_at:new Date().toISOString(),detail:{declaredValue,lotSubtotal,insuranceValue,manual:manualDeclaration}}],
      volume: input.volume,
      address: buildRecipient(customer),
      sf_order_id: cart.id,
      created_by: input.createdBy,
    })
    .select("id")
    .single();

  if (insertError) {
    await cancelOrder(cart.id, "Falha ao registrar o envio no CRM").catch(() => null);
    throw new Error(`Falha ao registrar o envio: ${insertError.message}`);
  }

  const shipmentId = inserted.id as string;

  const { error: linkError } = picked.length ? await admin.from("shipment_lots").insert(
    picked.map((lot) => ({ shipment_id: shipmentId, lot_id: lot.id })),
  ) : {error:null};
  if (linkError) {
    await admin.from("shipments").update({cancellation_origin:"rollback",cancellation_reason:`Falha ao vincular lotes: ${linkError.message}`.slice(0,500)}).eq("id",shipmentId);
    let confirmed=false;
    try { await cancelOrder(cart.id,"Falha ao vincular os lotes no CRM"); confirmed=normalizeSfStatus((await getOrderInfo(cart.id)).status)==="cancelled"; } catch { console.error("[shipments] cancelamento da vinculação não confirmado:",shipmentId); }
    if(confirmed) await admin.from("shipments").update({status:"cancelled",cancelled_at:new Date().toISOString()}).eq("id",shipmentId).eq("status","pending");
    throw new Error(confirmed ? "Falha ao vincular os lotes. A etiqueta foi cancelada e o histórico foi preservado." : "Falha ao vincular os lotes. O cancelamento ainda não foi confirmado; sincronize este envio antes de emitir outra etiqueta.");
  }

  const { error: storeError } = await admin.rpc('bind_shipment_contents', { p_shipment: shipmentId, p_expected: expectedContent });
  if (storeError) {
    const reason=`Falha ao vincular conteúdo: ${storeError.message}`.slice(0,500);
    await admin.from('shipments').update({cancellation_origin:'rollback',cancellation_reason:reason}).eq('id',shipmentId);
    let confirmed=false;
    try{await cancelOrder(cart.id,'Falha de validação do conteúdo do pacote no CRM');confirmed=normalizeSfStatus((await getOrderInfo(cart.id)).status)==='cancelled';}catch{console.error('[shipments] cancelamento compensatório não confirmado:',shipmentId);}
    if(confirmed)await admin.from('shipments').update({ status: 'cancelled', cancelled_at: new Date().toISOString() }).eq('id', shipmentId).eq('status','pending');
    throw new Error(confirmed?`${storeError.message} A etiqueta foi cancelada automaticamente antes da conclusão.`:`${storeError.message} O cancelamento da etiqueta ainda não foi confirmado. Não emita outra; sincronize o envio.`);
  }

  // 3) Pagamento com o saldo da carteira — pode falhar (sem saldo).
  let warning: string | undefined;
  try {
    await assertBoundStorePayments(shipmentId,input.createdBy);
    await checkoutOrders([cart.id]);
    const info = await getOrderInfo(cart.id);
    const shipment = await getShipmentById(shipmentId);
    if (shipment) await applyOrderInfo(shipment, info);
  } catch (error) {
    // Sem debito, o consumo do claim nao fica preso na etiqueta pending.
    await admin.rpc('release_freight_consumption',{p_shipment:shipmentId,p_actor:input.createdBy}).then(()=>null,()=>null);
    warning =
      `Etiqueta criada, mas o pagamento falhou: ${
        error instanceof Error ? error.message : "erro desconhecido"
      } Recarregue a carteira da SuperFrete e use “Pagar etiqueta”.`;
  }

  const shipment = await getShipmentById(shipmentId);
  if (!shipment) throw new Error("Envio criado, mas não foi possível recarregá-lo.");
  return { shipment, warning };
}

async function assertShipmentPayments(customerId:string,day:string){
  const admin=createAdminClient();
  const {error}=await admin.rpc('assert_customer_shipping_ready_for_date',{p_customer:customerId,p_day:day});
  if(error)throw new Error(error.message || 'Não foi possível conferir as pendências do cliente.');
}

export async function storeShippingBlock(customerId:string, day:string) {
  const {error}=await createAdminClient().rpc('assert_store_shipping_ready',{p_customer:customerId,p_day:day});
  return error ? error.message : null;
}

async function assertBoundStorePayments(shipmentId:string,actorId?:string|null) {
  const {error:raffleError}=await createAdminClient().rpc('assert_shipment_raffle_payments',{p_shipment:shipmentId});
  if(raffleError)throw new Error(raffleError.message || 'Não foi possível conferir os pagamentos dos prêmios.');
  const {error:freightError}=await createAdminClient().rpc('assert_shipment_freight',{p_shipment:shipmentId});
  if(freightError)throw new Error(freightError.message);
  // Claim ANTES do debito SuperFrete: consumo duplicado ou frete
  // pendente explode aqui, nao depois de debitar a carteira.
  const {error:claimError}=await createAdminClient().rpc('claim_shipment_freight',{p_shipment:shipmentId,p_actor:actorId??null});
  if(claimError)throw new Error(claimError.message);
  const {data,error}=await createAdminClient().from('store_orders').select('id').eq('shipment_id',shipmentId).neq('payment_status','paid').limit(1);
  if(error || data?.length)throw new Error('Confira o pagamento dos produtos da loja vinculados antes de pagar a etiqueta.');
}

export async function payShipment(id: string, actorId?: string | null): Promise<Shipment> {
  const shipment = await getShipmentById(id);
  if (!shipment) throw new Error("Envio não encontrado.");
  if (shipment.delivery_method === "motoboy" || !shipment.sf_order_id) throw new Error("Esta é uma entrega própria. Use as ações de motoboy, sem etiqueta SuperFrete.");
  if (shipment.status !== "pending") {
    throw new Error("Este envio não está aguardando pagamento.");
  }

  await assertShipmentPayments(shipment.customer_id,shipment.batch_date);
  await assertBoundStorePayments(shipment.id,actorId);

  // Claim atômico: só quem leva o UPDATE dispara o checkout. Sem isso dois
  // cliques (ou dois admins) chamam checkoutOrders ao mesmo tempo e debitem a
  // carteira duas vezes. Se o pagamento falhar, volta para `pending` — quem
  // conseguir o claim de novo tenta em seguida.
  const admin = createAdminClient();
  const { data: claimed, error: claimError } = await admin
    .from("shipments")
    .update({ status: "released" })
    .eq("id", shipment.id)
    .eq("status", "pending")
    .select("id");

  if (claimError || !claimed || claimed.length === 0) {
    await admin.rpc('release_freight_consumption',{p_shipment:shipment.id,p_actor:actorId??null}).then(()=>null,()=>null);
    if (claimError) throw new Error(`Falha ao pagar etiqueta: ${claimError.message}`);
    throw new Error("O pagamento desta etiqueta já está em andamento.");
  }

  // `applyStatusChange` compara contra o status do objeto local e usa um
  // UPDATE condicional — sem sincronizar aqui, o patch (rastreio, etiqueta,
  // preço) não seria aplicado.
  shipment.status = "released";

  // Fase 1: checkout. O saldo ainda não saiu, então se falhar devolver o
  // claim para `pending` é seguro — a próxima tentativa recomeça do zero.
  try {
    await checkoutOrders([shipment.sf_order_id]);
  } catch (error) {
    const { error: revertError } = await admin
      .from("shipments")
      .update({ status: "pending" })
      .eq("id", shipment.id)
      .eq("status", "released")
      .select("id");
    if (revertError) console.error("[shipments] reverter claim:", revertError);
    shipment.status = "pending";

    throw new Error(
      `${error instanceof Error ? error.message : "Falha ao pagar a etiqueta."} ` +
        "Confira o saldo da carteira em web.superfrete.com.",
    );
  }

  // Fase 2: o débito JÁ aconteceu. Daqui em diante não se devolve o claim —
  // reverter para `pending` faria o próximo clique chamar o checkout de novo
  // e debitar a carteira duas vezes. Mantemos `released` (pagamento aceito na
  // SuperFrete) para o "Sincronizar" da tela concluir rastreio e etiqueta.
  try {
    const info = await getOrderInfo(shipment.sf_order_id);
    await applyOrderInfo(shipment, info);
  } catch (error) {
    console.error("[shipments] etiqueta paga, falha ao ler o pedido:", error);
    throw new Error(
      "Etiqueta paga, mas não foi possível ler os dados do envio. " +
        "Use “Sincronizar” para concluir. " +
        `(${error instanceof Error ? error.message : "erro desconhecido"})`,
    );
  }

  const updated = await getShipmentById(id);
  if (!updated) throw new Error("Envio não encontrado após pagamento.");
  return updated;
}

/** Reconciliação diária: valores de postagem podem chegar depois do webhook. */
export async function reconcileShipmentCosts(budgetMs = 12000): Promise<{ checked: number; failed: number }> {
  if (!sfConfigured() || budgetMs < 1000) return { checked: 0, failed: 0 };
  const deadline = Date.now() + Math.min(15000, budgetMs);
  const admin = createAdminClient();
  const { data, error } = await admin.from("shipments")
    .select("id")
    .in("status", ["posted", "delivered"])
    .not("sf_order_id", "is", null)
    .gte("batch_date", new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10))
    .or(`price_checked_at.is.null,price_checked_at.lt.${new Date(Date.now() - 12 * 3600000).toISOString()}`)
    .order("price_checked_at", { ascending: true, nullsFirst: true })
    .limit(60);
  if (error) throw new Error("Não foi possível consultar os custos dos envios.");
  let checked = 0; let failed = 0;
  for (let offset = 0; offset < (data?.length ?? 0) && deadline - Date.now() > 1000; offset += 3) {
    const results = await Promise.allSettled((data ?? []).slice(offset, offset + 3).map(async row => {
      const shipment = await getShipmentById(row.id);
      // Pode ter sido cancelado por outra operação desde a seleção.
      if (!shipment || !shipment.sf_order_id || shipment.delivery_method === "motoboy" || !["posted", "delivered"].includes(shipment.status)) return false;
      const remaining = deadline - Date.now();
      if (remaining < 500) return false;
      const info = await getOrderInfo(shipment.sf_order_id, Math.min(8000, remaining));
      await applyOrderInfo(shipment, info);
      return true;
    }));
    for (const result of results) {
      if (result.status === "rejected") failed++;
      else if (result.value) checked++;
    }
  }
  return { checked, failed };
}

export async function syncShipment(id: string): Promise<Shipment> {
  const shipment = await getShipmentById(id);
  if (!shipment) throw new Error("Envio não encontrado.");
  if (shipment.delivery_method === "motoboy" || !shipment.sf_order_id) throw new Error("Esta é uma entrega própria. Use as ações de motoboy, sem etiqueta SuperFrete.");

  const info = await getOrderInfo(shipment.sf_order_id);
  await applyOrderInfo(shipment, info);

  const updated = await getShipmentById(id);
  if (!updated) throw new Error("Envio não encontrado após sincronizar.");
  return updated;
}

export async function cancelShipment(id: string): Promise<Shipment> {
  const shipment = await getShipmentById(id);
  if (!shipment) throw new Error("Envio não encontrado.");
  if (shipment.delivery_method === "motoboy" || !shipment.sf_order_id) throw new Error("Esta é uma entrega própria. Use as ações de motoboy, sem etiqueta SuperFrete.");
  if (shipment.status !== "pending" && shipment.status !== "released") {
    throw new Error("Só é possível cancelar antes da postagem.");
  }

  await createAdminClient().from('shipments').update({cancellation_origin:'admin',cancellation_reason:'Cancelamento solicitado pela equipe no painel.'}).eq('id',id);
  await cancelOrder(shipment.sf_order_id, "Cancelado pelo CRM CarasLegends");
  if(normalizeSfStatus((await getOrderInfo(shipment.sf_order_id)).status)!=='cancelled')throw new Error('Cancelamento solicitado, mas ainda não confirmado pela SuperFrete. Sincronize o envio.');

  const result = await applyStatusChange(shipment, "cancelled", {
    cancelled_at: new Date().toISOString(),
  });
  if (!result.ok && result.reason !== `already_${shipment.status}`) {
    throw new Error("Etiqueta cancelada na SuperFrete, mas o status local não mudou.");
  }

  const updated = await getShipmentById(id);
  if (!updated) throw new Error("Envio não encontrado após cancelamento.");
  return updated;
}

/** (Re)busca o link do PDF da etiqueta. */
export async function refreshPrintUrl(id: string): Promise<{ url: string }> {
  const shipment = await getShipmentById(id);
  if (!shipment) throw new Error("Envio não encontrado.");
  if (shipment.delivery_method === "motoboy" || !shipment.sf_order_id) throw new Error("Esta é uma entrega própria. Use as ações de motoboy, sem etiqueta SuperFrete.");

  const url = await tagPrintUrl(shipment.sf_order_id);

  const admin = createAdminClient();
  const { error } = await admin
    .from("shipments")
    .update({ label_print_url: url })
    .eq("id", id);
  if (error) throw new Error(`Falha ao salvar o link da etiqueta: ${error.message}`);

  return { url };
}

/* -------------------------------------------------------------------------- */
/*  Webhook                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Aplica um evento do webhook SuperFrete. Idempotente: eventos repetidos ou
 * fora de ordem só acrescentam dados ao histórico, sem regredir status.
 */
export async function applySuperfreteEvent(input: {
  sfOrderId: string;
  event: string;
  data: Record<string, unknown>;
}): Promise<TransitionResult> {
  const shipment = await getShipmentBySfId(input.sfOrderId);
  if (!shipment) return { ok: false, reason: "not_found" };

  const now = new Date().toISOString();
  const events = ((shipment as unknown as { events?: ShipmentEvent[] }).events ??
    []) as ShipmentEvent[];

  const targetByEvent: Record<string, ShipmentStatus> = {
    "order.created": "pending",
    "order.released": "released",
    "order.generated": "released",
    "order.posted": "posted",
    "order.delivered": "delivered",
    "order.cancelled": "cancelled",
  };
  const target = targetByEvent[input.event];
  if (!target) return { ok: true, reason: "ignored" };

  const str = (key: string) => {
    const value = input.data[key];
    return typeof value === "string" && value ? value : null;
  };

  const tracking = str("tracking");
  const trackingUrl =
    str("tracking_url") ??
    (tracking ? fallbackTrackingUrl(tracking) : null) ??
    shipment.tracking_url;

  const patch: Record<string, unknown> = {
    events: [...events, { event: input.event, received_at: now }].slice(-50),
  };
  // Eventos fora de ordem não podem sobrescrever um preço mais recente.
  // Consulta autenticada ao provedor em vez de confiar no preço do evento.
  const currentInfo = await getOrderInfo(input.sfOrderId);
  const currentPrice = superfreteOrderPrice(currentInfo, shipment.price, shipment.original_price);
  if (currentPrice != null) {
    patch.price = currentPrice;
    patch.price_checked_at = now;
    patch.price_observation_source = "api";
  }
  if (tracking) patch.tracking_code = tracking;
  if (trackingUrl) patch.tracking_url = trackingUrl;
  if (target === "released") {
    patch.paid_at = str("paid_at") ?? shipment.paid_at ?? now;
  }
  if (target === "posted") {
    patch.posted_at = str("posted_at") ?? shipment.posted_at ?? now;
  }
  if (target === "delivered") {
    patch.delivered_at = str("delivered_at") ?? shipment.delivered_at ?? now;
  }
  if (target === "cancelled") {
    patch.cancellation_origin=shipment.cancellation_origin??'superfrete';
    patch.cancelled_at = str("canceled_at") ?? shipment.cancelled_at ?? now;
  }

  // Mesmo status (ou regressão): grava histórico/rastreio sem tocar em status.
  if (target === shipment.status) {
    const admin = createAdminClient();
    const { error } = await admin
      .from("shipments")
      .update(patch)
      .eq("id", shipment.id);
    if (error) throw new Error(`Falha ao atualizar envio: ${error.message}`);
    return { ok: true, reason: "same_status" };
  }

  return applyStatusChange(shipment, target, patch);
}
