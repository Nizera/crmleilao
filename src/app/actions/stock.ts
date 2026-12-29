"use server";

import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";

import { catalogDeleteDecision, parsePositiveNumber, parsePrecoCents } from "@/lib/catalog-item";
import { requireAdmin } from "@/lib/dal";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const failure = (error: string): ActionResult<never> => ({ ok: false, error });

const adjustSchema = z.object({
  stock_item_id: z.string().trim().min(1, "Item inválido"),
  qty: z
    .string()
    .trim()
    .regex(/^-?\d{1,4}$/, "Quantidade inválida (use um número inteiro)"),
  note: z.string().trim().max(500).optional(),
});

/**
 * Ajuste manual de saldo: entrada de mercadoria, correção ou contagem.
 * Delta positivo soma, negativo subtrai. Sempre grava no ledger.
 */
export async function adjustStock(
  formData: FormData,
): Promise<ActionResult<{ qty_on_hand: number }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") {
      return failure("Seu perfil é somente leitura.");
    }

    const parsed = adjustSchema.safeParse({
      stock_item_id: formData.get("stock_item_id"),
      qty: formData.get("qty"),
      note: formData.get("note") ?? "",
    });

    if (!parsed.success) {
      return failure(parsed.error.issues[0]?.message ?? "Dados inválidos.");
    }

    const delta = Number(parsed.data.qty);
    if (delta === 0) return failure("Quantidade não pode ser zero.");

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("adjust_stock", {
      p_item_id: parsed.data.stock_item_id,
      p_qty: delta,
      p_note: parsed.data.note ?? null,
    });

    if (error) return failure(`Falha ao ajustar estoque: ${error.message}`);

    updateTag("dashboard");
    revalidatePath("/admin/estoque");
    revalidatePath("/admin/lotes");

    return { ok: true, data: { qty_on_hand: Number(data) } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

const catalogAdjustSchema = z.object({
  catalogo_id: z.string().uuid("Item inválido"),
  qty: z.string().trim().regex(/^-?\d{1,4}$/, "Quantidade inválida (use um número inteiro)"),
});

/** Ajuste de saldo de item do catálogo (Prizm) na aba Catálogo do Estoque. Delta, como nas Legends. */
export async function adjustCatalogStock(formData: FormData): Promise<ActionResult<{ qty_on_hand: number }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const parsed = catalogAdjustSchema.safeParse({
      catalogo_id: formData.get("catalogo_id"), qty: formData.get("qty"),
    });
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Dados inválidos.");
    const delta = Number(parsed.data.qty);
    if (delta === 0) return failure("Quantidade não pode ser zero.");
    const supabase = await createClient();
    // Ajuste só pela RPC com trava e histórico (quarentena 48h): ela confere
    // o ocupado (reserva + aguardando pagamento + quarentena) e grava a
    // movimentação. Sem a migração (PGRST202), falha fechada — nenhum
    // upsert direto em catalogo_estoque, que furaria a trava e o histórico.
    const { data: ajustado, error: ajusteError } = await supabase.rpc("catalogo_ajustar_estoque", {
      p_catalogo_id: parsed.data.catalogo_id, p_delta: delta,
      p_motivo: null, p_actor: profile.name ?? profile.role,
    });
    if (ajusteError?.code === "PGRST202") {
      return failure("O ajuste de saldo precisa da atualização do banco (quarentena de 48h). Nenhum saldo foi alterado.");
    }
    if (ajusteError) return failure(ajusteError.message);
    revalidatePath("/admin/estoque");
    return { ok: true, data: { qty_on_hand: Number(ajustado) } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

const packagingSchema = z.object({
  catalogo_id: z.string().uuid("Item inválido"),
  peso_kg: z.string().trim().max(10),
  altura_cm: z.string().trim().max(10),
  largura_cm: z.string().trim().max(10),
  comprimento_cm: z.string().trim().max(10),
  caixa_indicada: z.string().trim().max(80),
});
function packagingNumber(raw: string, label: string, max: number): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(",", "."));
  if (!Number.isFinite(value) || value <= 0 || value > max) {
    throw new Error(`${label} inválido (use número maior que zero, ex.: 0,45).`);
  }
  return Math.round(value * 1000) / 1000;
}
/** Peso/medidas/caixa do item do catálogo: pré-preenche a etiqueta do lote arrematado. */
export async function updateCatalogPackaging(formData: FormData): Promise<ActionResult<{ codigo: string }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const parsed = packagingSchema.safeParse({
      catalogo_id: formData.get("catalogo_id"), peso_kg: formData.get("peso_kg") ?? "",
      altura_cm: formData.get("altura_cm") ?? "", largura_cm: formData.get("largura_cm") ?? "",
      comprimento_cm: formData.get("comprimento_cm") ?? "", caixa_indicada: formData.get("caixa_indicada") ?? "",
    });
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Dados inválidos.");
    const supabase = await createClient();
    const { data, error } = await supabase.from("catalogo_figurinhas").update({
      peso_kg: packagingNumber(parsed.data.peso_kg, "Peso", 100),
      altura_cm: packagingNumber(parsed.data.altura_cm, "Altura", 300),
      largura_cm: packagingNumber(parsed.data.largura_cm, "Largura", 300),
      comprimento_cm: packagingNumber(parsed.data.comprimento_cm, "Comprimento", 300),
      caixa_indicada: parsed.data.caixa_indicada || null,
      updated_at: new Date().toISOString(),
    }).eq("id", parsed.data.catalogo_id).select("codigo").maybeSingle();
    if (error) return failure(`Falha ao salvar embalagem: ${error.message}`);
    if (!data) return failure("Item não encontrado.");
    revalidatePath("/admin/estoque");
    return { ok: true, data: { codigo: data.codigo as string } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}


const catalogItemSchema = z.object({
  catalogo_id: z.string().uuid("Item inválido"),
  nome: z.string().trim().min(2, "Nome muito curto.").max(160),
  preco: z.string().trim().max(12),
  peso_kg: z.string().trim().max(10),
  altura_cm: z.string().trim().max(10),
  largura_cm: z.string().trim().max(10),
  comprimento_cm: z.string().trim().max(10),
  caixa_indicada: z.string().trim().max(80),
});

/**
 * Edição completa do item do catálogo: nome, inicial de referência, foto,
 * peso, medidas e caixa indicada. Foto nova sobe para o bucket lot-images
 * em agent/<uuid>/<arquivo> (padrão aceito pela Programação); a foto antiga
 * não é apagada, porque lotes já montados podem apontar para ela.
 */
export async function updateCatalogItem(formData: FormData): Promise<ActionResult<{ codigo: string }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const parsed = catalogItemSchema.safeParse({
      catalogo_id: formData.get("catalogo_id"), nome: formData.get("nome") ?? "",
      preco: formData.get("preco") ?? "", peso_kg: formData.get("peso_kg") ?? "",
      altura_cm: formData.get("altura_cm") ?? "", largura_cm: formData.get("largura_cm") ?? "",
      comprimento_cm: formData.get("comprimento_cm") ?? "", caixa_indicada: formData.get("caixa_indicada") ?? "",
    });
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Dados inválidos.");
    const supabase = await createClient();
    const { data: current } = await supabase.from("catalogo_figurinhas")
      .select("id,codigo").eq("id", parsed.data.catalogo_id).maybeSingle();
    if (!current) return failure("Item não encontrado.");

    let imagemUrl: string | undefined;
    const foto = formData.get("foto");
    if (foto instanceof File && foto.size > 0) {
      const ext = foto.type === "image/jpeg" ? "jpg" : foto.type === "image/png" ? "png" : foto.type === "image/webp" ? "webp" : null;
      if (!ext) return failure("Foto inválida: envie JPG, PNG ou WebP.");
      if (foto.size > 5_000_000) return failure("Foto muito grande: use até 5 MB.");
      const path = `agent/${crypto.randomUUID()}/${crypto.randomUUID()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("lot-images")
        .upload(path, foto, { contentType: foto.type, upsert: false });
      if (uploadError) return failure(`Falha ao enviar a foto: ${uploadError.message}`);
      imagemUrl = supabase.storage.from("lot-images").getPublicUrl(path).data.publicUrl;
    }

    const { data, error } = await supabase.from("catalogo_figurinhas").update({
      nome: parsed.data.nome,
      preco_cents: parsePrecoCents(parsed.data.preco),
      peso_kg: parsePositiveNumber(parsed.data.peso_kg, "Peso", 100),
      altura_cm: parsePositiveNumber(parsed.data.altura_cm, "Altura", 300),
      largura_cm: parsePositiveNumber(parsed.data.largura_cm, "Largura", 300),
      comprimento_cm: parsePositiveNumber(parsed.data.comprimento_cm, "Comprimento", 300),
      caixa_indicada: parsed.data.caixa_indicada || null,
      ...(imagemUrl ? { imagem_url: imagemUrl } : {}),
      updated_at: new Date().toISOString(),
    }).eq("id", parsed.data.catalogo_id).select("codigo").maybeSingle();
    if (error) return failure(`Falha ao salvar o item: ${error.message}`);
    if (!data) return failure("Item não encontrado.");
    revalidatePath("/admin/estoque");
    return { ok: true, data: { codigo: data.codigo as string } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/**
 * Excluir item do catálogo. Com saldo ou vínculo em programação, arquiva
 * (ativo=false) em vez de apagar, preservando lotes e histórico; sem
 * vínculo e saldo zero, exclui de verdade. Foto e financeiro nunca são
 * apagados aqui.
 */
export async function deleteCatalogItem(formData: FormData): Promise<ActionResult<{ codigo: string; archived: boolean; reason?: string }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const id = z.string().uuid("Item inválido").safeParse(formData.get("catalogo_id"));
    if (!id.success) return failure("Item inválido.");
    // Cliente administrativo após requireAdmin: catalogo_figurinhas não tem
    // política RLS de DELETE, então com a sessão do usuário a exclusão
    // apagava zero linhas sem erro e a tela dizia "excluído" com o item
    // ainda na grade (bug relatado em 26/12/2026).
    const supabase = createAdminClient();
    const { data: item } = await supabase.from("catalogo_figurinhas")
      .select("id,codigo,nome").eq("id", id.data).maybeSingle();
    if (!item) return failure("Item não encontrado.");
    const [{ data: estoque }, { count: linkedLots }] = await Promise.all([
      supabase.from("catalogo_estoque").select("qty_on_hand").eq("catalogo_id", id.data).maybeSingle(),
      supabase.from("auction_program_lots").select("id", { count: "exact", head: true })
        .contains("catalogo_ids", [id.data]),
    ]);
    const decision = catalogDeleteDecision({
      qtyOnHand: Number(estoque?.qty_on_hand ?? 0),
      linkedLots: linkedLots ?? 0,
    });
    if (decision.action === "archive") {
      const { data: archived, error } = await supabase.from("catalogo_figurinhas")
        .update({ ativo: false, updated_at: new Date().toISOString() }).eq("id", id.data)
        .select("id").maybeSingle();
      if (error) return failure(`Falha ao arquivar o item: ${error.message}`);
      if (!archived) return failure("Não foi possível arquivar o item. Atualize a página e tente novamente.");
      revalidatePath("/admin/estoque");
      return { ok: true, data: { codigo: item.codigo as string, archived: true, reason: decision.reason } };
    }
    const { data: deleted, error } = await supabase.from("catalogo_figurinhas")
      .delete().eq("id", id.data).select("id").maybeSingle();
    if (error) return failure(`Falha ao excluir o item: ${error.message}`);
    if (!deleted) return failure("Não foi possível excluir o item. Atualize a página e tente novamente.");
    revalidatePath("/admin/estoque");
    return { ok: true, data: { codigo: item.codigo as string, archived: false } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}

/**
 * Resolve um alerta gravado do estoque (pagamento tardio sem unidade,
 * estorno postado...): marca `resolvido_at` e ele some da tela. Alertas
 * derivados na leitura (quarentena vencendo) não têm id e não passam aqui.
 * A tabela só aceita escrita do service role, por isso o cliente
 * administrativo depois do requireAdmin (mesmo padrão de deleteCatalogItem).
 */
export async function resolveCatalogAlertAction(
  formData: FormData,
): Promise<ActionResult<{ id: number }>> {
  try {
    const { profile } = await requireAdmin();
    if (profile.role === "viewer") return failure("Seu perfil é somente leitura.");
    const id = Number(formData.get("alerta_id") ?? formData.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return failure("Alerta inválido.");
    const { data, error } = await createAdminClient()
      .from("catalogo_alertas")
      .update({ resolvido_at: new Date().toISOString() })
      .eq("id", id)
      .is("resolvido_at", null)
      .select("id")
      .maybeSingle();
    if (error) {
      return failure(
        error.code === "PGRST205" || error.code === "42P01"
          ? "Resolver alertas precisa da atualização do banco (quarentena de 48h). Nenhum alerta foi alterado."
          : `Falha ao resolver alerta: ${error.message}`,
      );
    }
    if (!data) return failure("Alerta não encontrado ou já resolvido. Atualize a página.");
    revalidatePath("/admin/estoque");
    return { ok: true, data: { id: Number(data.id) } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}
