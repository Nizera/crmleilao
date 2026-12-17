"use server";

import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";

import { requireAdmin } from "@/lib/dal";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import { createClient } from "@/lib/supabase/server";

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
    const { data: current } = await supabase.from("catalogo_estoque")
      .select("qty_on_hand").eq("catalogo_id", parsed.data.catalogo_id).maybeSingle();
    const next = Math.max(0, Number(current?.qty_on_hand ?? 0) + delta);
    const { error } = await supabase.from("catalogo_estoque")
      .upsert({ catalogo_id: parsed.data.catalogo_id, qty_on_hand: next, updated_at: new Date().toISOString() });
    if (error) return failure(`Falha ao ajustar saldo: ${error.message}`);
    revalidatePath("/admin/estoque");
    return { ok: true, data: { qty_on_hand: next } };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure(error instanceof Error ? error.message : "Erro inesperado.");
  }
}
