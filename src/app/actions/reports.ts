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
import { canUseReportFunctions, REPORT_FUNCTIONS_DENIED } from "@/lib/report-access";

const failure = (error: string): ActionResult<never> => ({ ok: false, error });


export async function moveReportItemsToBoxesAction(input: unknown): Promise<ActionResult<{ moved: number }>> {
  try {
    const { user } = await requireAdmin();
    if (!canUseReportFunctions(user.email)) return failure(REPORT_FUNCTIONS_DENIED);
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
 * Altera o envio dos itens selecionados do relatório: adia para uma data
 * posterior ou antecipa para uma data anterior, desvinculando os que já
 * estão em etiqueta pendente/aguardando postagem. A operação é atômica no
 * banco e registra direção, motivo e responsável em auditoria. Antecipar é
 * ação manual consciente do operador; o banco recusa envio já encerrado.
 */
export async function changeReportItemsShippingAction(input: unknown): Promise<ActionResult<{ changed: number; linked: number; direction: string }>> {
  try {
    const { user } = await requireAdmin();
    if (!canUseReportFunctions(user.email)) return failure(REPORT_FUNCTIONS_DENIED);
    const ids = z.array(z.uuid("Selecione itens válidos para alterar o envio.")).max(100, "Selecione no máximo 100 itens.").refine(values => values.length === new Set(values).size, "A seleção contém itens duplicados.");
    const parsed = z.object({
      lotIds: ids,
      issueIds: ids,
      storeIds: ids,
      direction: z.enum(["postpone", "anticipate"], "Escolha adiar ou antecipar o envio."),
      targetDate: z.iso.date("Escolha a data de envio."),
      reason: z.string().trim().refine(value => [...value].length >= 3 && [...value].length <= 500, "Informe o motivo da alteração com 3 a 500 caracteres."),
      responsible: z.string().trim().refine(value => [...value].length >= 2 && [...value].length <= 120, "Informe o nome do responsável com 2 a 120 caracteres."),
      requestId: z.uuid("Solicitação de alteração inválida. Atualize o relatório.").optional(),
    }).refine(value => {
      const all = [...value.lotIds, ...value.issueIds, ...value.storeIds];
      return all.length >= 1 && all.length <= 100 && all.length === new Set(all).size;
    }, "Selecione de 1 a 100 itens diferentes para alterar o envio.").safeParse(input);
    if (!parsed.success) {
      return failure(parsed.error.issues[0]?.message ?? "Confira a seleção, a data, o motivo e o responsável.");
    }
    const { data, error } = await (await createClient()).rpc("change_report_items_shipping", {
      p_lot_ids: parsed.data.lotIds,
      p_issue_ids: parsed.data.issueIds,
      p_store_ids: parsed.data.storeIds,
      p_reason: parsed.data.reason,
      p_responsible: parsed.data.responsible,
      p_request_id: parsed.data.requestId ?? null,
      p_direction: parsed.data.direction,
      p_target_date: parsed.data.targetDate,
    });
    if (error?.code === "PGRST202") return failure("A alteração de envio pelo relatório precisa da atualização do banco. Nenhum item foi alterado.");
    if (error) return failure(error.code === "P0001" || error.code === "42501" ? error.message : "Não foi possível alterar o envio da seleção. Nenhum item foi alterado.");
    for (const path of ["/admin/relatorios", "/admin/envios", "/admin/lotes", "/admin/pendencias", "/admin/rifa/premios", "/admin/fidelidade/resgates", "/painel"]) revalidatePath(path, "layout");
    return { ok: true, data: { changed: Number(data.changed ?? data.postponed), linked: Number(data.linked), direction: String(data.direction ?? parsed.data.direction) } };
  } catch (error) { rethrowIfRedirect(error); return failure("Não foi possível alterar o envio da seleção. Atualize o relatório e tente novamente."); }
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
    const { user } = await requireAdmin();
    if (!canUseReportFunctions(user.email)) return failure(REPORT_FUNCTIONS_DENIED);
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

/** Estorna a movimentação dos itens selecionados (lote), voltando para "a separar". */
export async function unmoveReportItemsAction(input: unknown): Promise<ActionResult<{ unmoved: number }>> {
  try {
    const { user } = await requireAdmin();
    if (!canUseReportFunctions(user.email)) return failure(REPORT_FUNCTIONS_DENIED);
    const ids = z.array(z.uuid("Selecione itens válidos para estornar.")).max(100, "Selecione no máximo 100 itens.").refine(values => values.length === new Set(values).size, "A seleção contém itens duplicados.");
    const parsed = z.object({ lotIds: ids, issueIds: ids }).refine(value => {
      const all = [...value.lotIds, ...value.issueIds];
      return all.length >= 1 && all.length <= 100 && all.length === new Set(all).size;
    }, "Selecione de 1 a 100 itens diferentes para estornar.").safeParse(input);
    if (!parsed.success) return failure("Selecione de 1 a 100 itens diferentes para estornar.");
    const { data, error } = await (await createClient()).rpc("unmove_report_items", { p_lot_ids: parsed.data.lotIds, p_issue_ids: parsed.data.issueIds });
    if (error?.code === "PGRST202") return failure("O estorno de movimentação precisa da atualização do banco. Nenhum item foi alterado.");
    if (error) return failure(error.code === "P0001" || error.code === "42501" ? error.message : "Não foi possível estornar a movimentação. Nenhum item foi alterado.");
    for (const path of ["/admin/relatorios", "/admin/estoque", "/admin/lotes", "/admin/pendencias", "/admin/rifa/premios", "/admin/envios", "/painel"]) revalidatePath(path, "layout");
    return { ok: true, data: { unmoved: Number(data.unmoved) } };
  } catch (error) { rethrowIfRedirect(error); return failure("Não foi possível estornar a movimentação."); }
}
