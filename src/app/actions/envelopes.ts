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
import { ensureEnvelopePix, getEnvelopeOrder, loadEnvelopePanel, syncEnvelopeOrder, reconcileEnvelopePayments } from "@/lib/envelopes-server";
import type { EnvelopeOrder, EnvelopePanelState } from "@/lib/envelopes";

function refresh() { for (const path of ["/painel/envelopes", "/admin/pacotinhos", "/admin/relatorios", "/admin/envios"]) revalidatePath(path); }
function errorResult(error: unknown) { rethrowIfRedirect(error); return { ok: false as const, error: error instanceof Error ? error.message : "Não foi possível concluir. Atualize e tente novamente." }; }

export async function getEnvelopePanelAction(): Promise<ActionResult<EnvelopePanelState>> {
  try { const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id); return { ok: true, data: await loadEnvelopePanel(customer.id) }; } catch (e) { return errorResult(e); }
}
export async function createEnvelopeOrderAction(input: { requestKey: string; catalogId?: string; quantity: number; expectedUnitPrice?: number; kind: "pack" | "freight" }): Promise<ActionResult<{ order: EnvelopeOrder; warning?: string }>> {
  try {
    const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id);
    const parsed = z.object({ requestKey: z.uuid(), catalogId: z.enum(["lendas", "estrelas", "desafiante"]).optional(), quantity: z.number().int().min(1).max(10), expectedUnitPrice: z.number().int().positive().optional(), kind: z.enum(["pack", "freight"]) }).parse(input);
    if (!await allow("store-checkout", "envelope:" + customer.id)) throw new Error("Aguarde um momento antes de tentar novamente.");
    const { data, error } = await createAdminClient().rpc("create_envelope_order_at_price", { p_expected_cents: parsed.expectedUnitPrice ?? null, p_customer: customer.id, p_request: parsed.requestKey, p_catalog: parsed.catalogId ?? null, p_quantity: parsed.quantity, p_kind: parsed.kind });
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
export async function openEnvelopeAction(id: string): Promise<ActionResult<EnvelopePanelState>> {
  try {
    const { customer } = await requireCustomer(); await requireEnvelopeAccess(customer.id); z.uuid().parse(id);
    // Draw inputs are cryptographic, generated here; the client never selects the reward.
    const { error } = await createAdminClient().rpc("open_envelope_unit", { p_customer: customer.id, p_unit: id, p_roll: randomInt(1000000), p_player_roll: randomInt(1000000) });
    if (error) throw new Error(error.message);
    refresh(); return { ok: true, data: await loadEnvelopePanel(customer.id) };
  } catch (e) { return errorResult(e); }
}
export async function openEnvelopeBatchAction(ids: string[]): Promise<ActionResult<{ player: string; rarity: string }[]>> {
  try {
    const { customer } = await requireCustomer();
    await requireEnvelopeAccess(customer.id);
    const units = z.array(z.uuid()).min(1).max(10).parse(ids);
    if (new Set(units).size !== units.length) throw new Error("Pacote repetido.");
    const db = createAdminClient();
    for (const unit of units) {
      const { error } = await db.rpc("open_envelope_unit", {
        p_customer: customer.id, p_unit: unit, p_roll: randomInt(1000000), p_player_roll: randomInt(1000000),
      });
      if (error) throw new Error("A abertura foi interrompida. Confira a coleção e os pacotes restantes.");
    }
    const { data, error } = await db.from("envelope_units").select("id, player, rarity").eq("customer_id", customer.id).in("id", units);
    if (error) throw error;
    const byId = new Map((data ?? []).map(u => [u.id, u]));
    const rewards = units.map(id => {
      const unit = byId.get(id);
      if (!unit?.player || !unit.rarity) throw new Error("Consulte as figurinhas na coleção.");
      return { player: String(unit.player), rarity: String(unit.rarity) };
    });
    refresh();
    return { ok: true, data: rewards };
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
    if (!id) {
      const fee = z.coerce.number().min(0).max(100).parse(form.get("fee_percent"));
      const { error } = await db.from("envelope_settings").update({ enabled: form.get("enabled") === "on", fee_percent: fee }).eq("id", true);
      if (error) throw error;
    } else {
      z.enum(["lendas", "estrelas", "desafiante"]).parse(id);
      const price = z.coerce.number().positive().max(100000).parse(String(form.get("price") ?? "").replace(",", "."));
      const players = z.array(z.string().trim().min(1)).min(1).max(100).parse(String(form.get("players") ?? "").split(/\r?\n/).map(x => x.trim()).filter(Boolean));
      const chances = [0, 1, 2, 3].map(i => z.coerce.number().min(0).max(100).parse(String(form.get("chance_" + i)).replace(",", ".")));
      if (Math.abs(chances.reduce((a, b) => a + b, 0) - 100) > 0.000001) throw new Error("As probabilidades precisam somar 100%.");
      for (const player of players) for (const rarity of ["Lilás", "Bronze", "Prata", "Dourada"]) if (!envelopeImage(player, rarity)) throw new Error(`Falta imagem de ${player} ${rarity}.`);
      const image = z.enum(["/envelopes/envelope-lendas-named-v2.png", "/envelopes/envelope-estrelas-named-v2.png", "/envelopes/envelope-desafiante-named-v2.png"]).parse(form.get("image"));
      const { error } = await db.from("envelope_catalog").update({ image, price_cents: Math.round(price * 100), players: [...new Set(players)], chances, active: form.get("active") === "on", updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw error;
    }
    const { error } = await db.from("envelope_events").insert({ actor_id: profile.id, event: "configuration_updated", detail: Object.fromEntries(form) });
    if (error) throw error;
    refresh(); return { ok: true, data: null };
  } catch (e) { return errorResult(e); }
}
export async function reconcileEnvelopesAction(): Promise<ActionResult<{ checked: number; failed: number }>> {
  try { const { profile } = await requireAdmin(); if (profile.role === "viewer") throw new Error("Seu perfil é somente leitura."); const data = await reconcileEnvelopePayments(20000); refresh(); return { ok: true, data }; } catch (e) { return errorResult(e); }
}
