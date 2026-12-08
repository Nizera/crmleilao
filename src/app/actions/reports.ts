"use server";

import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  getSeparationReport,
  type SeparationReport,
} from "@/lib/reports-server";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import { isIsoDay } from "@/lib/dates";

const failure = (error: string): ActionResult<never> => ({ ok: false, error });


export async function moveReportItemsToBoxesAction(input: unknown): Promise<ActionResult<{ moved: number }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const ids = z.array(z.uuid("Selecione itens válidos para movimentar.")).max(100, "Selecione no máximo 100 itens.").refine(values => values.length === new Set(values).size, "A seleção contém itens duplicados.");
    const parsed = z.object({ lotIds: ids, issueIds: ids }).refine(value => {
      const all = [...value.lotIds, ...value.issueIds];
      return all.length >= 1 && all.length <= 100 && all.length === new Set(all).size;
    }, "Selecione de 1 a 100 itens diferentes para movimentar.").safeParse(input);
    if (!parsed.success) return failure("Selecione de 1 a 100 itens diferentes para movimentar.");
    const { data, error } = await (await createClient()).rpc("move_report_items_to_boxes", { p_lot_ids: parsed.data.lotIds, p_issue_ids: parsed.data.issueIds });
    if (error?.code === "PGRST202") return failure("A movimentação de prêmios em lote precisa da atualização 0089 no banco.");
    if (error) return failure(error.code === "P0001" || error.code === "42501" ? error.message : "Não foi possível movimentar a seleção. Nenhum item foi alterado.");
    for (const path of ["/admin/relatorios", "/admin/estoque", "/admin/lotes", "/admin/pendencias", "/admin/rifa/premios", "/admin/envios", "/painel"]) revalidatePath(path, "layout");
    return { ok: true, data: { moved: Number(data.moved) } };
  } catch (error) { rethrowIfRedirect(error); return failure("Não foi possível movimentar a seleção."); }
}

/**
 * Adia itens selecionados do relatório para o próximo envio, desvinculando
 * os que já estão em etiqueta pendente/aguardando postagem. A operação é
 * atômica no banco e registra motivo/responsável em auditoria.
 */
export async function postponeReportItemsAction(input: unknown): Promise<ActionResult<{ postponed: number; linked: number }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const ids = z.array(z.uuid("Selecione itens válidos para adiar.")).max(100, "Selecione no máximo 100 itens.").refine(values => values.length === new Set(values).size, "A seleção contém itens duplicados.");
    const parsed = z.object({
      lotIds: ids,
      issueIds: ids,
      storeIds: ids,
      reason: z.string().trim().refine(value => [...value].length >= 3 && [...value].length <= 500, "Informe o motivo do adiamento com 3 a 500 caracteres."),
      responsible: z.string().trim().refine(value => [...value].length >= 2 && [...value].length <= 120, "Informe o nome do responsável com 2 a 120 caracteres."),
      requestId: z.uuid("Solicitação de adiamento inválida. Atualize o relatório.").optional(),
    }).refine(value => {
      const all = [...value.lotIds, ...value.issueIds, ...value.storeIds];
      return all.length >= 1 && all.length <= 100 && all.length === new Set(all).size;
    }, "Selecione de 1 a 100 itens diferentes para adiar.").safeParse(input);
    if (!parsed.success) {
      return failure(parsed.error.issues[0]?.message ?? "Confira a seleção, o motivo e o responsável.");
    }
    const { data, error } = await (await createClient()).rpc("postpone_report_items", {
      p_lot_ids: parsed.data.lotIds,
      p_issue_ids: parsed.data.issueIds,
      p_store_ids: parsed.data.storeIds,
      p_reason: parsed.data.reason,
      p_responsible: parsed.data.responsible,
      p_request_id: parsed.data.requestId ?? null,
    });
    if (error?.code === "PGRST202") return failure("O adiamento pelo relatório precisa da atualização do banco. Nenhum item foi alterado.");
    if (error) return failure(error.code === "P0001" || error.code === "42501" ? error.message : "Não foi possível adiar a seleção. Nenhum item foi alterado.");
    for (const path of ["/admin/relatorios", "/admin/envios", "/admin/lotes", "/admin/pendencias", "/admin/rifa/premios", "/admin/fidelidade/resgates", "/painel"]) revalidatePath(path, "layout");
    return { ok: true, data: { postponed: Number(data.postponed), linked: Number(data.linked) } };
  } catch (error) { rethrowIfRedirect(error); return failure("Não foi possível adiar a seleção. Atualize o relatório e tente novamente."); }
}

/** Recarrega o relatório de separação quando a data muda na tela. */
export async function getSeparationReportAction(
  shippingDate: string,
): Promise<ActionResult<SeparationReport>> {
  try {
    await requireAdmin();
    if (shippingDate !== "all" && !isIsoDay(shippingDate)) return failure("Data inválida.");
    return { ok: true, data: await getSeparationReport(shippingDate) };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure("Falha ao gerar o relatório. Atualize a tela e tente novamente.");
  }
}

/** Registra a separação física selecionada e debita o estoque atomicamente. */
export async function moveLotsToCustomerBoxesAction(
  rawIds: unknown,
): Promise<ActionResult<{ moved: number }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 100 ||
      rawIds.some((id) => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
      return failure("Selecione de 1 a 100 lotes válidos.");
    }
    const ids = rawIds as string[];
    if (new Set(ids).size !== ids.length) return failure("A seleção contém lotes duplicados.");
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("move_lots_to_customer_boxes", {
      p_lot_ids: ids,
    });
    if (error) return failure(error.code === "P0001" || error.code === "42501" ? error.message : "Não foi possível movimentar os lotes. Nenhum item foi alterado.");
    revalidatePath("/admin/relatorios");
    revalidatePath("/admin/estoque");
    revalidatePath("/admin/lotes");
    return { ok: true, data: { moved: Number(data) } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure("Não foi possível movimentar os lotes.");
  }
}
