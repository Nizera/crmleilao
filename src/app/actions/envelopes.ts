"use server";
import { requireEnvelopeAccess } from "@/lib/envelope-access-server";
import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin, requireCustomer } from "@/lib/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { allow } from "@/lib/ratelimit";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import { envelopeImage } from "@/lib/envelope-images";
import { ensureEnvelopePix, getEnvelopeOrder, loadEnvelopePanel, syncEnvelopeOrder, reconcileEnvelopePayments, loadEnvelopeCollectionPage, loadEnvelopeOrdersPage, loadEnvelopeUnits } from "@/lib/envelopes-server";
import type { EnvelopeCollection } from "@/lib/envelope-collections";
import type { EnvelopeOrder, EnvelopePanelState, EnvelopeUnit } from "@/lib/envelopes";

function refresh() { for (const path of ["/painel/envelopes", "/admin/pacotinhos", "/admin/relatorios", "/admin/envios"]) revalidatePath(path); }
function errorResult(error: unknown) { rethrowIfRedirect(error); return { ok: false as const, error: error instanceof Error ? error.message : "Não foi possível concluir. Atualize e tente novamente." }; }

function refreshAlbum(){
  revalidatePath("/painel/envelopes/album");
  revalidatePath("/painel/perfil");
}
export async function getEnvelopePanelAction(): Promise<ActionResult<EnvelopePanelState>> {
  try { const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id); return { ok: true, data: await loadEnvelopePanel(customer.id) }; } catch (e) { return errorResult(e); }
}
export async function createEnvelopeOrderAction(input: { requestKey: string; catalogId?: string; quantity: number; expectedUnitPrice?: number; kind: "pack" | "freight"; shippingDate?: string }): Promise<ActionResult<{ order: EnvelopeOrder; warning?: string }>> {
  try {
    const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id);
    const parsed = z.object({ requestKey: z.uuid(), catalogId: z.enum(["lendas", "estrelas", "desafiante", "natal", "ano-novo"]).optional(), quantity: z.number().int().min(1).max(10), expectedUnitPrice: z.number().int().positive().optional(), kind: z.enum(["pack", "freight"]), shippingDate: z.iso.date().optional() }).parse(input);
    if (parsed.catalogId === "ano-novo" && Date.now() < Date.parse("2026-12-29T21:00:00-03:00")) throw new Error("A edição de Ano Novo abre às 21h de Brasília.");
    if (!await allow("store-checkout", "envelope:" + customer.id)) throw new Error("Aguarde um momento antes de tentar novamente.");
    // Frete com data paga só aquela data de envio; sem data, o banco mira a
    // primeira data em aberto com frete devido.
    const { data, error } = parsed.kind === "freight" && parsed.shippingDate
      ? await createAdminClient().rpc("create_envelope_freight_order", { p_customer: customer.id, p_request: parsed.requestKey, p_day: parsed.shippingDate })
      : await createAdminClient().rpc("create_envelope_order_at_price", { p_expected_cents: parsed.expectedUnitPrice ?? null, p_customer: customer.id, p_request: parsed.requestKey, p_catalog: parsed.catalogId ?? null, p_quantity: parsed.quantity, p_kind: parsed.kind });
    if (error) throw new Error(error.message);
    let order = await getEnvelopeOrder(String(data), customer.id), warning: string | undefined;
    try { order = await ensureEnvelopePix(order); } catch (e) { warning = e instanceof Error ? e.message : "Pix em preparação. Tente consultar novamente."; }
    refresh(); return { ok: true, data: { order, warning } };
  } catch (e) { return errorResult(e); }
}
export async function getEnvelopePaymentAction(id: string): Promise<ActionResult<EnvelopeOrder>> {
  try {
    const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id); z.uuid().parse(id);
    if (!await allow("store-sync", "envelope:" + customer.id)) throw new Error("Aguarde um momento para consultar novamente.");
    const current = await ensureEnvelopePix(await getEnvelopeOrder(id, customer.id));
    await syncEnvelopeOrder(current); const order = await getEnvelopeOrder(id, customer.id);
    if (order.status === "paid") refresh();
    return { ok: true, data: order };
  } catch (e) { return errorResult(e); }
}
export async function openEnvelopeAction(id: string): Promise<ActionResult<EnvelopeUnit[]>> {
  try {
    const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id); z.uuid().parse(id);
    if (!await allow("envelope-open", customer.id)) throw new Error("Aguarde um momento antes de abrir mais pacotes.");
    // Draw inputs are cryptographic, generated here; the client never selects the reward.
    const { error } = await createAdminClient().rpc("open_envelope_unit", { p_customer: customer.id, p_unit: id, p_roll: randomInt(1000000), p_player_roll: randomInt(1000000) });
    if (error) throw new Error(error.message);
    refresh(); refreshAlbum(); return { ok: true, data: await loadEnvelopeUnits(customer.id, [id]) };
  } catch (e) { return errorResult(e); }
}
export async function openEnvelopeBatchAction(ids: string[]): Promise<ActionResult<EnvelopeUnit[]>> {
  try {
    const { customer } = await requireCustomer();
    await requireEnvelopeAccess(customer.id);
    const units = z.array(z.uuid()).min(1).max(10).parse(ids);
    if (new Set(units).size !== units.length) throw new Error("Pacote repetido.");
    if (!await allow("envelope-open", customer.id)) throw new Error("Aguarde um momento antes de retomar a abertura.");
    const { error } = await createAdminClient().rpc("open_envelope_batch", {
      p_customer: customer.id, p_units: units,
      p_rolls: units.map(() => randomInt(1000000)), p_player_rolls: units.map(() => randomInt(1000000)),
    });
    if (error) throw new Error("A abertura foi interrompida. Toque em Retomar abertura.");
    refresh();
    const opened = await loadEnvelopeUnits(customer.id, units);
    refreshAlbum();
    const byId = new Map(opened.map(unit => [unit.id, unit]));
    return { ok: true, data: units.map(id => {
      const unit = byId.get(id);
      if (!unit?.player || !unit.rarity) throw new Error("Retome a abertura para recuperar suas figurinhas.");
      return unit;
    }) };
  } catch (e) { return errorResult(e); }
}
export async function getEnvelopeHistoryAction(kind: "collection" | "orders", offset: number, query = "", collection: EnvelopeCollection = "all") {
  try {
    const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id);
    z.enum(["collection", "orders"]).parse(kind); z.number().int().min(0).max(1000000).parse(offset);
    z.string().max(100).parse(query);
    z.enum(["all", "lendas", "estrelas", "desafiante", "natal", "ano-novo", "live"]).parse(collection);
    if (!await allow("loyalty-read", "envelope:" + customer.id)) throw new Error("Aguarde para carregar mais.");
    if (kind === "orders") return { ok: true as const, kind, ...await loadEnvelopeOrdersPage(customer.id, offset) };
    return { ok: true as const, kind, ...await loadEnvelopeCollectionPage(customer.id, offset, query, collection) };
  } catch (e) { return errorResult(e); }
}
export async function handleEnvelopeLogisticsAction(id: string, action: "box" | "reopen" | "reschedule", day?: string): Promise<ActionResult<null>> {
  try {
    const { profile } = await requireAdmin(); if (profile.role === "viewer") throw new Error("Seu perfil é somente leitura.");
    z.uuid().parse(id); z.enum(["box", "reopen", "reschedule"]).parse(action);
    if (action === "reschedule") z.iso.date().parse(day);
    const db = await createClient(); const { error } = await db.rpc("handle_envelope_logistics", { p_id: id, p_action: action, p_day: day ?? null });
    if (error) throw new Error(error.message);
    refresh(); return { ok: true, data: null };
  } catch (e) { return errorResult(e); }
}
export async function configureEnvelopesAction(form: FormData): Promise<ActionResult<null>> {
  try {
    const { profile } = await requireAdmin(); if (profile.role !== "owner") throw new Error("Somente administradores podem configurar os pacotinhos.");
    const db = createAdminClient();
    const id = String(form.get("catalog_id") ?? "");
    let values: Record<string, unknown>;
    if (!id) {
      const fee = z.coerce.number().min(0).max(100).parse(form.get("fee_percent"));
      values = { enabled: form.get("enabled") === "on", fee_percent: fee };
    } else if (id === "ano-novo") {
      const price = 35;
      values = {image:"/envelopes/envelope-ano-novo-2027.png", price_cents: Math.round(price*100),
        players:["Prizm","Gold Crumple"], chances:[50,50,0,0], active:form.get("active")==="on"};
    } else {
      z.enum(["lendas", "estrelas", "desafiante", "natal"]).parse(id);
      const price = z.coerce.number().positive().max(100000).parse(String(form.get("price") ?? "").replace(",", "."));
      const players = z.array(z.string().trim().min(1)).min(1).max(100).parse(String(form.get("players") ?? "").split(/\r?\n/).map(x => x.trim()).filter(Boolean));
      const chances = [0, 1, 2, 3].map(i => z.coerce.number().min(0).max(100).parse(String(form.get("chance_" + i)).replace(",", ".")));
      if (Math.abs(chances.reduce((a, b) => a + b, 0) - 100) > 0.000001) throw new Error("As probabilidades precisam somar 100%.");
      for (const player of players) for (const rarity of ["Lilás", "Bronze", "Prata", "Dourada"]) if (!envelopeImage(player, rarity)) throw new Error(`Falta imagem de ${player} ${rarity}.`);
      const image = z.enum(["/envelopes/envelope-lendas-named-v2.png", "/envelopes/envelope-estrelas-named-v2.png", "/envelopes/envelope-desafiante-named-v2.png", "/envelopes/envelope-natal-named-v2.webp"]).parse(form.get("image"));
      values = { image, price_cents: Math.round(price * 100), players: [...new Set(players)], chances, active: form.get("active") === "on" };
    }
    const { error } = await db.rpc("configure_envelopes_atomic", {p_actor:profile.id, p_catalog:id || null, p_values:values});
    if (error) throw error;
    refresh(); return { ok: true, data: null };
  } catch (e) { return errorResult(e); }
}
export async function reconcileEnvelopesAction(): Promise<ActionResult<{ checked: number; failed: number }>> {
  try { const { profile } = await requireAdmin(); if (profile.role === "viewer") throw new Error("Seu perfil é somente leitura."); const data = await reconcileEnvelopePayments(20000); refresh(); return { ok: true, data }; } catch (e) { return errorResult(e); }
}

export async function setEnvelopePublicAccessAction(enabled: boolean): Promise<ActionResult<null>> {
  try {
    const {profile} = await requireAdmin();
    if (profile.role !== "owner") throw new Error("Somente o proprietário pode alterar o acesso.");
    z.boolean().parse(enabled);
    const {error} = await createAdminClient().rpc("set_envelope_public_access", {p_actor:profile.id,p_enabled:enabled});
    if (error) throw error;
    revalidatePath("/painel","layout");
    revalidatePath("/admin/pacotinhos/configuracao");
    refresh();
    return {ok:true,data:null};
  } catch (e) {return errorResult(e);}
}

// Concessão gratuita de pacote prêmio (equipe): cria/vincula o item de
// separação valor zero e libera os pacotes em "Para abrir", sem cobrança,
// Pix ou frete. Idempotente pela chave da solicitação e pelo PEN.
export async function grantEnvelopePacksAction(form: FormData): Promise<ActionResult<{ id: string }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") throw new Error("Seu perfil é somente leitura.");
    const parsed = z.object({
      customer_id: z.uuid(),
      catalog_id: z.enum(["lendas", "estrelas", "desafiante", "natal", "ano-novo"]),
      quantity: z.coerce.number().int().min(1).max(10),
      shipping_date: z.iso.date(),
      reason: z.string().trim().min(1).max(2000),
      logistics_id: z.uuid().optional(),
      request_key: z.uuid().optional(),
    }).parse({
      customer_id: form.get("customer_id"),
      catalog_id: form.get("catalog_id"),
      quantity: form.get("quantity"),
      shipping_date: form.get("shipping_date"),
      reason: form.get("reason"),
      logistics_id: form.get("logistics_id") || undefined,
      request_key: form.get("request_key") || undefined,
    });
    const { data, error } = await createAdminClient().rpc("grant_envelope_packs", {
      p_actor: profile.id,
      p_request: parsed.request_key ?? crypto.randomUUID(),
      p_customer: parsed.customer_id,
      p_catalog: parsed.catalog_id,
      p_quantity: parsed.quantity,
      p_shipping_date: parsed.shipping_date,
      p_reason: parsed.reason,
      p_logistics: parsed.logistics_id ?? null,
    });
    if (error) throw new Error(error.message);
    refresh();
    revalidatePath("/admin/pendencias");
    return { ok: true, data: { id: String(data) } };
  } catch (e) { return errorResult(e); }
}
