"use server";
import { shipmentValues } from "@/lib/shipment-values";
import { z } from "zod";
import { allow } from "@/lib/ratelimit";

import { listStoreShippingOrders,storeDeclaredTotal,type StoreShippingOrder } from "@/lib/store-shipping";
import { listLogisticsShippingItems, type LogisticsShippingItem } from "@/lib/logistics-shipping";
import { logisticsDeclaredTotal } from "@/lib/shipment-content";
import {nextShippingDate} from "@/lib/lots";
import { revalidatePath, revalidateTag } from "next/cache";

import { logWaMessage } from "@/app/actions/lots";
import { requireAdmin, searchCustomers, type Customer } from "@/lib/dal";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import {
  quoteFrete,
  sfConfigured,
  sfSandbox,
  SUPERFRETE_SERVICES,
  type SfQuoteOption,
} from "@/lib/superfrete";
import {
  canPayShipment,
  defaultShipmentVolume,
  type Shipment,
} from "@/lib/shipments";
import {
  cancelShipment,
  emitShipment,
  ensureSuperfreteWebhook,
  getOrigin,
  getShipmentById,
  getWebhookSecret,
  listEligibleShipmentLots,
  missingRecipientFields,
  payShipment,
  refreshPrintUrl,
  syncShipment,
  storeShippingBlock,
  type EligibleShipmentLot,
} from "@/lib/shipments-server";
import { renderTemplate, DEFAULT_SETTINGS } from "@/lib/settings";
import { siteUrl, todayISO } from "@/lib/lots";
import { freightPeriodForDate,freightPeriodEnd } from "@/lib/freight";
import { isoDayAdd } from "@/lib/dates";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { waMessageLink } from "@/lib/lots";

const failure = (error: string): ActionResult<never> => ({ ok: false, error });
export async function recordExternalFreightPayment(customerId:string,day:string,reason:string):Promise<ActionResult>{
 try{const {profile}=await requireAdmin();if(profile.role==='viewer')return failure('Seu perfil é somente leitura.');
 if(!z.object({customerId:z.uuid(),day:z.iso.date(),reason:z.string().trim().min(5).max(350)}).safeParse({customerId,day,reason}).success)return failure('Confira a data e informe o motivo da confirmação.');
 const {error}=await(await createClient()).rpc('record_external_freight_payment',{p_customer:customerId,p_day:day,p_reason:reason.trim()});
 if(error)return failure(error.code==='P0001'?error.message:'Não foi possível registrar. Confira a migration do frete externo.');
 revalidateShipmentPaths();revalidatePath('/admin/cobrancas');return {ok:true,data:null};
 }catch(error){rethrowIfRedirect(error);return failure('Não foi possível registrar o frete pago por fora.');}
}
/** Frete por conta da empresa: libera a emissão sem gerar os R$ 20 no financeiro. */
export async function releaseCompanyFreight(customerId:string,day:string,reason:string):Promise<ActionResult>{
 try{const {profile}=await requireAdmin();if(profile.role==='viewer')return failure('Seu perfil é somente leitura.');
 if(!z.object({customerId:z.uuid(),day:z.iso.date(),reason:z.string().trim().min(5).max(350)}).safeParse({customerId,day,reason}).success)return failure('Confira a data e informe o motivo da liberação.');
 const {error}=await(await createClient()).rpc('release_company_freight',{p_customer:customerId,p_day:day,p_reason:reason.trim()});
 if(error)return failure(error.code==='P0001'?error.message:'Não foi possível liberar. Confira a migration do frete da empresa.');
 revalidateShipmentPaths();return {ok:true,data:null};
 }catch(error){rethrowIfRedirect(error);return failure('Não foi possível liberar o frete pela empresa.');}
}
export async function getShipmentPriceHistoryAction(id: string): Promise<ActionResult<NonNullable<Shipment["priceHistory"]>>> {
  try {
    await requireAdmin();
    if (!z.uuid().safeParse(id).success) return failure("Envio inválido.");
    const { data, error } = await (await createClient()).from("shipment_price_history")
      .select("id,previous_price,current_price,observed_at,source").eq("shipment_id", id)
      .order("observed_at", { ascending: false }).order("id", { ascending: false }).limit(50);
    if (error) return failure("Não foi possível carregar o histórico de custo.");
    return { ok: true, data: data ?? [] };
  } catch (error) { rethrowIfRedirect(error); return failure("Não foi possível carregar o histórico de custo."); }
}
export async function releaseExternalPrizeFreight(customerId:string,lotIds:string[],reason:string):Promise<ActionResult>{
 try{
  const {profile}=await requireAdmin();
  if(profile.role==='viewer'||!await allow('store-catalog-write',profile.id))return failure('Seu perfil não permite liberar fretes.');
  if(!z.object({customerId:z.uuid(),lotIds:z.array(z.uuid()).min(1).max(500),reason:z.string().trim().min(5).max(500)}).safeParse({customerId,lotIds,reason}).success)return failure('Confira os prêmios e informe o motivo.');
  const {error}=await (await createClient()).rpc('release_external_prize_freight',{p_customer:customerId,p_lots:lotIds,p_reason:reason.trim()});
  if(error)return failure(error.code==='P0001'?error.message:'Não foi possível liberar. Confira se a migration 0050 foi aplicada.');
  revalidateShipmentPaths();revalidatePath('/admin/relatorios');return {ok:true,data:null};
 }catch(error){rethrowIfRedirect(error);return failure('Não foi possível liberar o frete agora.');}
}

function revalidateShipmentPaths() {
  // Dashboard em stale-while-revalidate: emitir etiqueta não força o
  // recálculo do histórico inteiro na próxima abertura. As demais telas são
  // dinâmicas e leem o estado atual ao navegar; só Envios (tela do operador)
  // é invalidada de imediato.
  revalidateTag("dashboard", "max");
  revalidatePath("/admin/envios");
}

/** Busca de clientes para o formulário de envio. */
export async function searchShipmentCustomers(
  query: string,
): Promise<ActionResult<Customer[]>> {
  try {
    await requireAdmin();
    return { ok: true, data: await searchCustomers(query) };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

export type ShipmentContext = {
  paymentBlock: string | null;
  storeOrders:StoreShippingOrder[];
  logisticsPending: LogisticsShippingItem[];
  storeBlock: string | null;
  lots: EligibleShipmentLot[];
  /** Campos da ficha que faltam para emitir a etiqueta. */
  missing: string[];
  /** Resumo do endereço para exibição. */
  addressLine: string | null;
  defaultBatchDate: string | null;
  defaultVolume: ReturnType<typeof defaultShipmentVolume>;
  originReady: boolean;
  superfreteReady: boolean;
  sandbox: boolean;
  webhookActive: boolean;
};

/** Contexto da tela "Novo envio" (lotes elegíveis + pendências + ambiente). */
export async function loadShipmentContext(
  customerId: string,
  batchDate?:string,
): Promise<ActionResult<ShipmentContext>> {
  try {
    await requireAdmin();

    if(batchDate&&!z.iso.date().safeParse(batchDate).success)return failure('Data de envio inválida.');

    const supabase = await createClient();
    const { data: customer, error } = await supabase
      .from("customers")
      .select(
        "name, email, cpf_cnpj, phone_e164, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state",
      )
      .eq("id", customerId)
      .maybeSingle();

    if (error) return failure(`Falha ao carregar cliente: ${error.message}`);
    if (!customer) return failure("Cliente não encontrado.");

    const allLots = await listEligibleShipmentLots(customerId);
    const missing = missingRecipientFields(
      customer as Parameters<typeof missingRecipientFields>[0],
    );

    const addressParts = [
      customer.address_street,
      customer.address_number,
      customer.address_district,
      customer.address_city,
      customer.address_state,
      customer.address_cep,
    ].filter(Boolean) as string[];

    const shippingDates = allLots
      .map((lot) => lot.shipping_date)
      .filter((date): date is string => Boolean(date))
      .sort();
    const defaultBatchDate = batchDate??shippingDates[0] ?? nextShippingDate(todayISO());
    const lots=allLots.filter(l=>!l.shipping_date||l.shipping_date<=defaultBatchDate);
    const storeOrders=await listStoreShippingOrders(customerId,defaultBatchDate);
    const logisticsPending = await listLogisticsShippingItems(customerId, defaultBatchDate ?? todayISO());
    const { error: paymentError } = await createAdminClient().rpc("assert_customer_shipping_ready_for_date", {p_customer:customerId,p_day:defaultBatchDate});
    if (paymentError && paymentError.code !== "P0001") return failure("Não foi possível conferir os pagamentos. Atualize a tela antes de emitir.");

    return {
      ok: true,
      data: {
        paymentBlock: paymentError?.message ?? null,
        lots,
        storeOrders,
        logisticsPending: logisticsPending ?? [],
        storeBlock: await storeShippingBlock(customerId, defaultBatchDate ?? todayISO()),
        missing,
        addressLine: addressParts.length > 0 ? addressParts.join(", ") : null,
        defaultBatchDate,
        defaultVolume: defaultShipmentVolume(Math.max(1, lots.length + storeOrders.length + (logisticsPending?.length ?? 0))),
        originReady: (await getOrigin()) !== null,
        superfreteReady: sfConfigured(),
        sandbox: sfSandbox(),
        webhookActive: (await getWebhookSecret()) !== null,
      },
    };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

type VolumeInput = {
  height: number;
  width: number;
  length: number;
  weight: number;
};

function parseVolume(raw: unknown): VolumeInput {
  const volume = (raw ?? {}) as Record<string, unknown>;
  const parsed = {
    height: Number(volume.height),
    width: Number(volume.width),
    length: Number(volume.length),
    weight: Number(volume.weight),
  };
  const valid = Object.values(parsed).every(
    (value) => Number.isFinite(value) && value > 0,
  );
  if (!valid) throw new Error("Dimensões da caixa inválidas.");
  return parsed;
}

/** Um envio de leilão nunca junta mais que isso de lote; teto contra payload gigante. */
const MAX_SHIPMENT_LOT_IDS = 500;

function parseLotIds(raw: unknown): string[] {
  let ids: string[] | null = null;
  if (Array.isArray(raw)) ids = raw.map(String);
  else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) ids = parsed.map(String);
    } catch {
      /* cai no erro abaixo */
    }
  }
  if (!ids) throw new Error("Lista de lotes inválida.");
  if (ids.length > MAX_SHIPMENT_LOT_IDS) {
    throw new Error(`Lista de lotes grande demais (máximo ${MAX_SHIPMENT_LOT_IDS}).`);
  }
  return ids;
}

/** Seguro vindo do form: vazio/nulo = usar a soma dos lotes. Aceita "25,63". */
function parseInsurance(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const value =
    typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Seguro declarado inválido (use números, ex.: 25,63).");
  }
  return Math.round(value * 100) / 100;
}

async function insuranceFor(
  customerId: string,
  lotIds: string[],
  day:string,
): Promise<number> {
  const eligible = await listEligibleShipmentLots(customerId,day);
  const picked = eligible.filter((lot) => lotIds.includes(lot.id));
  const storeOrders=await listStoreShippingOrders(customerId,day);
  const logistics = await listLogisticsShippingItems(customerId,day);
  const logisticsTotal = logisticsDeclaredTotal(logistics);
  if(picked.length!==lotIds.length || new Set(lotIds).size!==lotIds.length)throw new Error("Revise os lotes selecionados.");
  if (!picked.length && !storeOrders.length && !logistics.some(i=>['raffle','envelope','replacement'].includes(i.source_kind)))throw new Error("Nenhum lote, produto ou prêmio elegível.");
  const storeTotal=storeDeclaredTotal(storeOrders);
  return (
    Math.round(
      (logisticsTotal+storeTotal+picked.reduce((sum, lot) => sum + Number(lot.arremate_value), 0)) * 100,
    ) / 100
  );
}

/** Cotação multi-transportadora para os lotes escolhidos. */
export async function quoteShipmentAction(input: {
  customerId: string;
  lotIds: unknown;
  volume: unknown;
  insuranceValue?: unknown;
  declaredValue?: unknown;
  batchDate?:string;
}): Promise<ActionResult<{ options: SfQuoteOption[]; errors: string[] }>> {
  try {
    await requireAdmin();

    const lotIds = parseLotIds(input.lotIds);
    const volume = parseVolume(input.volume);
    const day=input.batchDate??nextShippingDate(todayISO());
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day)))return failure('Data de envio inválida.');
    const lotsInsurance = await insuranceFor(input.customerId, lotIds,day);
    const { insuranceValue }=shipmentValues(lotsInsurance,input.declaredValue,input.insuranceValue);

    const origin = await getOrigin();
    if (!origin) {
      return failure(
        "Endereço de origem incompleto. Preencha em Configuração → Endereço de origem (envios).",
      );
    }

    const supabase = await createClient();
    const { data: customer } = await supabase
      .from("customers")
      .select("address_cep")
      .eq("id", input.customerId)
      .maybeSingle();

    const destinationCep = customer?.address_cep?.replace(/[\s.-]/g, "");
    if (!destinationCep || !/^\d{8}$/.test(destinationCep) || destinationCep === "00000000") {
      return failure("Confira o CEP do cliente: informe 8 dígitos válidos.");
    }

    const { options, errors } = await quoteFrete({
      fromCep: origin.postal_code,
      toCep: destinationCep,
      volume,
      insuranceValue,
    });

    if (options.length === 0) {
      return failure(
        errors.length > 0
          ? `Nenhuma transportadora aceitou a cotação: ${errors.join(" · ")}`
          : "Nenhuma transportadora retornou opção para este CEP (confira a caixa, o peso e se há ponto de postagem próximo).",
      );
    }

    return { ok: true, data: { options, errors } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Emite a etiqueta (cart → insert → checkout) e devolve o envio. */
export async function emitShipmentAction(input: {
  customerId: string;
  lotIds: unknown;
  serviceId: number;
  volume: unknown;
  batchDate?: string | null;
  insuranceValue?: unknown;
  declaredValue?: unknown;
}): Promise<ActionResult<{ shipment: Shipment; warning?: string }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const service = SUPERFRETE_SERVICES.find((item) => item.id === input.serviceId);
    if (!service) return failure("Transportadora inválida.");

    const lotIds = parseLotIds(input.lotIds);
    const volume = parseVolume(input.volume);
    const insuranceOverride = parseInsurance(input.insuranceValue);
    const batchDate =
      typeof input.batchDate === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(input.batchDate)
        ? input.batchDate
        : null;

    const result = await emitShipment({
      customerId: input.customerId,
      lotIds,
      serviceId: service.id,
      volume,
      batchDate,
      insuranceValue: insuranceOverride,
      declaredValue:input.declaredValue,
      createdBy: profile.id,
    });

    revalidateShipmentPaths();
    return { ok: true, data: result };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Paga a etiqueta pendente com o saldo da carteira. */
export async function payShipmentAction(id: string): Promise<ActionResult<Shipment>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const shipment = await payShipment(id, profile.id);
    revalidateShipmentPaths();
    return { ok: true, data: shipment };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Ressincroniza status/rastreio direto da API (sem esperar o webhook). */
export async function syncShipmentAction(
  id: string,
): Promise<ActionResult<Shipment>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const shipment = await syncShipment(id);
    revalidateShipmentPaths();
    return { ok: true, data: shipment };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Cancela a etiqueta na SuperFrete (estorno para a carteira). */
export async function cancelShipmentAction(id: string): Promise<ActionResult<Shipment>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const shipment = await cancelShipment(id);
    revalidateShipmentPaths();
    return { ok: true, data: shipment };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Link do PDF da etiqueta (gera de novo se preciso). */
export async function printShipmentAction(
  id: string,
): Promise<ActionResult<{ url: string }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const shipment = await getShipmentById(id);
    if (!shipment) return failure("Envio não encontrado.");

    if (shipment.label_print_url && !canPayShipment(shipment.status)) {
      return { ok: true, data: { url: shipment.label_print_url } };
    }

    const result = await refreshPrintUrl(id);
    revalidateShipmentPaths();
    return { ok: true, data: result };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Cadastra o webhook SuperFrete (dono) e grava o secret. */
export async function ensureWebhookAction(): Promise<ActionResult<{ created: boolean }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role !== "owner") {
      return failure("Apenas o dono ativa o webhook.");
    }

    const result = await ensureSuperfreteWebhook();
    revalidateShipmentPaths();
    return { ok: true, data: result };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/**
 * Mensagem de aviso de envio (modelo de Configuração com rastreio).
 * O cliente abre o link e registra via logWaMessage.
 */
export async function getShippingNoticeAction(id: string): Promise<
  ActionResult<{ text: string; link: string }>
> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    let shipment = await getShipmentById(id);
    if (!shipment) return failure("Envio não encontrado.");
    if(!["released","posted","delivered"].includes(shipment.status))return failure("Emita a etiqueta antes de avisar o cliente.");
    if(!shipment.tracking_code){try{shipment=await syncShipment(id);}catch{/* O provedor pode liberar o código depois da etiqueta. */}}
    if(!["released","posted","delivered"].includes(shipment.status))return failure("A etiqueta não está ativa. Atualize o envio antes de avisar o cliente.");
    const dates=(shipment.lots??[]).map(lot=>lot.auction_date).filter((d):d is string=>!!d).sort();
    const start=freightPeriodForDate(dates[0]??shipment.batch_date);
    const end=isoDayAdd(freightPeriodEnd(freightPeriodForDate(dates.at(-1)??shipment.batch_date)),-1);

    const supabase = await createClient();
    const { data: settings } = await supabase
      .from("app_settings")
      .select("wa_shipping_template")
      .eq("id", true)
      .maybeSingle();

    const text = renderTemplate(
      settings?.wa_shipping_template ?? DEFAULT_SETTINGS.wa_shipping_template,
      {
        name: shipment.customer?.name?.split(" ")[0] ?? "",
        code: shipment.code,
        tracking: shipment.tracking_code??"Aguardando liberação pela transportadora; consulte o painel.",
        period_start: start.split('-').reverse().join('/'),
        period_end: end.split('-').reverse().join('/'),
        tracking_link: shipment.tracking_url??`${siteUrl()}/painel/envios`,
        link: `${siteUrl()}/painel/envios`,
      },
    );

    const phone = shipment.customer?.phone_e164 ?? "";
    return {
      ok: true,
      data: { text, link: waMessageLink(phone, text) },
    };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/** Registra no message_log que o aviso foi levado ao WhatsApp. */
export async function logShippingNotice(
  shipmentId: string,
  text: string,
  link: string,
): Promise<ActionResult> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const shipment = await getShipmentById(shipmentId);
    if (!shipment) return failure("Envio não encontrado.");
    const logged = await logWaMessage({
      customer_id: shipment.customer_id,
      kind: "shipping_notice",
      text_body: text,
      link,
    });
    if (!logged.ok) return logged;
    // Estado por envio: é o que faz o botão mostrar "Enviado" e persistir
    // ao recarregar. Sem isto o registro ficava só no message_log genérico.
    const { error } = await createAdminClient()
      .from("shipments")
      .update({ notice_sent_at: new Date().toISOString() })
      .eq("id", shipmentId);
    if (error) return failure(`Aviso registrado, mas o estado do botão falhou: ${error.message}`);
    revalidateShipmentPaths();
    return { ok: true, data: null };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}
