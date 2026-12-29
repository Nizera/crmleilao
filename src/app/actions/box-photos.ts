"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requireAdmin } from "@/lib/dal";
import {
  BOX_PHOTO_BUCKET,
  boxPhotoContentError,
  boxPhotoFileError,
  boxPhotoStoragePath,
  stripBoxPhotoMetadata,
  type BoxPhoto,
} from "@/lib/box-photo";
import { listBoxPhotosForAdmin } from "@/lib/box-photos-server";
import { isIsoDay } from "@/lib/dates";
import { canUseReportFunctions } from "@/lib/report-access";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import { createAdminClient } from "@/lib/supabase/admin";

const failure = (error: string): ActionResult<never> => ({ ok: false, error });

const boxKey = z.object({
  customerId: z.uuid("Cliente inválido. Atualize o relatório."),
  shippingDate: z.string().refine(isIsoDay, "Data de envio inválida. Atualize o relatório."),
});

/**
 * Permissão igual às outras funções de escrita do relatório de separação
 * (movimentar, estornar, alterar envio): só Hellen e Daniel
 * (canUseReportFunctions). Staff e viewer somente leitura não fotografam
 * nem removem — o padrão existente do relatório é esse; se o SAC precisar
 * fotografar com conta staff, Daniel libera aqui de forma explícita.
 * A leitura (listar) segue visível para toda a equipe admin, como a tela.
 */
const BOX_PHOTO_WRITE_DENIED =
  "Fotografar e remover a foto da caixa são funções do relatório, exclusivas de Hellen e Daniel.";

const MIGRATION_MISSING =
  "A foto da caixa precisa da atualização do banco antes de usar. Nenhuma foto foi alterada.";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Apaga arquivo do bucket checando o erro. Se falhar, registra o órfão
 * para reconciliação — nunca some em silêncio.
 */
async function removeStorageFile(admin: AdminClient, path: string, reason: string) {
  const { error } = await admin.storage.from(BOX_PHOTO_BUCKET).remove([path]);
  if (!error) return;
  console.error(`[box-photo] falha ao apagar arquivo (${reason}): path=${path} erro=${error.message}`);
  const { error: orphanError } = await admin
    .from("shipment_box_photo_orphans")
    .insert({ storage_path: path, reason });
  if (orphanError) {
    console.error(
      `[box-photo] órfão não registrado: path=${path} erro=${orphanError.message}`,
    );
  }
}

export async function listBoxPhotosAction(input: unknown): Promise<ActionResult<BoxPhoto[]>> {
  try {
    await requireAdmin();
    const parsed = boxKey.safeParse(input);
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Caixa inválida.");
    return { ok: true, data: await listBoxPhotosForAdmin(parsed.data.customerId, parsed.data.shippingDate) };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure("Não foi possível carregar as fotos da caixa.");
  }
}

/**
 * Foto do conteúdo da caixa na separação. Exige a confirmação de
 * privacidade: só a mercadoria no quadro, sem endereço, sem etiqueta
 * com nome e sem outro cliente. O arquivo é conferido pelo conteúdo
 * (magic bytes/dimensões) e os metadados (EXIF/GPS) são removidos no
 * servidor antes de gravar — o cliente já reencoda, isto é a segunda
 * trava.
 */
export async function uploadBoxPhotoAction(
  formData: FormData,
): Promise<ActionResult<BoxPhoto[]>> {
  try {
    const { user, profile } = await requireAdmin();
    if (profile.role === "viewer" || !canUseReportFunctions(user.email)) {
      return failure(BOX_PHOTO_WRITE_DENIED);
    }
    const parsed = boxKey.safeParse({
      customerId: formData.get("customerId"),
      shippingDate: formData.get("shippingDate"),
    });
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Caixa inválida.");
    if (formData.get("privacyConfirmed") !== "on") {
      return failure("Confirme que a foto mostra só a mercadoria, sem endereço e sem outro cliente.");
    }
    const file = formData.get("photo");
    if (!(file instanceof File)) return failure("Tire ou escolha a foto da caixa.");
    const fileError = boxPhotoFileError(file);
    if (fileError) return failure(fileError);

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const { error: contentError, info } = boxPhotoContentError(rawBytes, file.type);
    if (contentError || !info) return failure(contentError ?? "Foto inválida.");
    const bytes = stripBoxPhotoMetadata(rawBytes, info.mimeType);

    const admin = createAdminClient();
    const { data: customer, error: customerError } = await admin
      .from("customers")
      .select("id")
      .eq("id", parsed.data.customerId)
      .maybeSingle();
    if (customerError) return failure("Não foi possível conferir o cliente. Tente novamente.");
    if (!customer) return failure("Cliente não encontrado. Atualize o relatório.");

    // Regra única de vínculo: a PRIMEIRA etiqueta emitida da caixa
    // (mesma regra do trigger). Erro aqui falha fechado, sem foto órfã
    // de vínculo.
    const { data: shipment, error: shipmentError } = await admin
      .from("shipments")
      .select("id, status")
      .eq("customer_id", parsed.data.customerId)
      .eq("batch_date", parsed.data.shippingDate)
      .in("status", ["released", "posted", "delivered"])
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (shipmentError) return failure("Não foi possível conferir a etiqueta da caixa. Tente novamente.");

    const photoId = crypto.randomUUID();
    const path = boxPhotoStoragePath(
      parsed.data.customerId,
      parsed.data.shippingDate,
      photoId,
      info.mimeType,
    );
    const { error: uploadError } = await admin.storage
      .from(BOX_PHOTO_BUCKET)
      .upload(path, bytes, { contentType: info.mimeType, upsert: false });
    if (uploadError) return failure("Não foi possível enviar a foto. Tente novamente.");

    // Registro atômico com auditoria e trava de entregue; devolve o
    // caminho anterior para apagar o arquivo substituído.
    const { data: previousPath, error: upsertError } = await admin.rpc(
      "upsert_shipment_box_photo",
      {
        p_id: photoId,
        p_customer: parsed.data.customerId,
        p_date: parsed.data.shippingDate,
        p_shipment: shipment?.id ?? null,
        p_path: path,
        p_content_type: info.mimeType,
        p_size: bytes.length,
        p_actor: user.id,
      },
    );
    if (upsertError) {
      await removeStorageFile(admin, path, "registro da foto falhou");
      if (upsertError.code === "P0001") return failure(upsertError.message);
      if (["PGRST202", "42P01", "42883"].includes(upsertError.code ?? "")) {
        return failure(MIGRATION_MISSING);
      }
      console.error(`[box-photo] registro falhou: ${upsertError.message}`);
      return failure("Não foi possível registrar a foto. Tente novamente.");
    }
    if (typeof previousPath === "string" && previousPath && previousPath !== path) {
      await removeStorageFile(admin, previousPath, "foto substituída");
    }
    revalidatePath("/admin/relatorios");
    revalidatePath("/painel/envios");
    return {
      ok: true,
      data: await listBoxPhotosForAdmin(parsed.data.customerId, parsed.data.shippingDate),
    };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure("Não foi possível enviar a foto da caixa.");
  }
}

/** Remove foto errada (ex.: pegou endereço no quadro). Entregue não remove. */
export async function deleteBoxPhotoAction(input: unknown): Promise<ActionResult<BoxPhoto[]>> {
  try {
    const { user, profile } = await requireAdmin();
    if (profile.role === "viewer" || !canUseReportFunctions(user.email)) {
      return failure(BOX_PHOTO_WRITE_DENIED);
    }
    const parsed = boxKey
      .extend({ photoId: z.uuid("Foto inválida.") })
      .safeParse(input);
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Foto inválida.");
    const admin = createAdminClient();
    const { data: removedPath, error } = await admin.rpc("delete_shipment_box_photo", {
      p_photo: parsed.data.photoId,
      p_customer: parsed.data.customerId,
      p_date: parsed.data.shippingDate,
      p_actor: user.id,
    });
    if (error) {
      if (error.code === "P0001") return failure(error.message);
      if (["PGRST202", "42P01", "42883"].includes(error.code ?? "")) {
        return failure(MIGRATION_MISSING);
      }
      console.error(`[box-photo] remoção falhou: ${error.message}`);
      return failure("Não foi possível remover a foto.");
    }
    if (typeof removedPath !== "string" || !removedPath) {
      return failure("Foto não encontrada. Atualize o relatório.");
    }
    await removeStorageFile(admin, removedPath, "foto removida pela equipe");
    revalidatePath("/admin/relatorios");
    revalidatePath("/painel/envios");
    return {
      ok: true,
      data: await listBoxPhotosForAdmin(parsed.data.customerId, parsed.data.shippingDate),
    };
  } catch (error) {
    rethrowIfRedirect(error);
    return failure("Não foi possível remover a foto.");
  }
}
