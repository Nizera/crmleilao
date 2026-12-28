"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requireAdmin } from "@/lib/dal";
import {
  BOX_PHOTO_BUCKET,
  boxPhotoFileError,
  boxPhotoStoragePath,
  type BoxPhoto,
} from "@/lib/box-photo";
import { listBoxPhotosForAdmin } from "@/lib/box-photos-server";
import { isIsoDay } from "@/lib/dates";
import { rethrowIfRedirect, type ActionResult } from "@/lib/result";
import { createAdminClient } from "@/lib/supabase/admin";

const failure = (error: string): ActionResult<never> => ({ ok: false, error });

const boxKey = z.object({
  customerId: z.uuid("Cliente inválido. Atualize o relatório."),
  shippingDate: z.string().refine(isIsoDay, "Data de envio inválida. Atualize o relatório."),
});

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
 * privacidade: só a mercadoria no quadro, sem endereço e sem outro cliente.
 */
export async function uploadBoxPhotoAction(
  formData: FormData,
): Promise<ActionResult<BoxPhoto[]>> {
  try {
    const { user } = await requireAdmin();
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

    const admin = createAdminClient();
    const { data: customer, error: customerError } = await admin
      .from("customers")
      .select("id")
      .eq("id", parsed.data.customerId)
      .maybeSingle();
    if (customerError || !customer) return failure("Cliente não encontrado. Atualize o relatório.");

    // Se a etiqueta da caixa já foi emitida, a foto já nasce vinculada.
    const { data: shipment } = await admin
      .from("shipments")
      .select("id")
      .eq("customer_id", parsed.data.customerId)
      .eq("batch_date", parsed.data.shippingDate)
      .in("status", ["released", "posted", "delivered"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    // Uma foto geral por caixa: refazer substitui a anterior.
    const { data: previous } = await admin
      .from("shipment_box_photos")
      .select("id, storage_path")
      .eq("customer_id", parsed.data.customerId)
      .eq("shipping_date", parsed.data.shippingDate)
      .maybeSingle();

    const photoId = crypto.randomUUID();
    const path = boxPhotoStoragePath(
      parsed.data.customerId,
      parsed.data.shippingDate,
      photoId,
      file.type,
    );
    const { error: uploadError } = await admin.storage
      .from(BOX_PHOTO_BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false });
    if (uploadError) return failure("Não foi possível enviar a foto. Tente novamente.");

    const { error: insertError } = await admin.from("shipment_box_photos").upsert({
      id: photoId,
      customer_id: parsed.data.customerId,
      shipping_date: parsed.data.shippingDate,
      shipment_id: shipment?.id ?? null,
      storage_path: path,
      content_type: file.type,
      size_bytes: file.size,
      created_by: user.id,
      created_at: new Date().toISOString(),
    }, { onConflict: "customer_id,shipping_date" });
    if (insertError) {
      await admin.storage.from(BOX_PHOTO_BUCKET).remove([path]);
      return failure(
        insertError.code === "42P01"
          ? "A foto da caixa precisa da atualização do banco antes de usar."
          : "Não foi possível registrar a foto. Tente novamente.",
      );
    }

    if (previous && previous.storage_path !== path) {
      await admin.storage.from(BOX_PHOTO_BUCKET).remove([previous.storage_path]);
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

/** Remove foto errada (ex.: pegou endereço no quadro). */
export async function deleteBoxPhotoAction(input: unknown): Promise<ActionResult<BoxPhoto[]>> {
  try {
    await requireAdmin();
    const parsed = boxKey
      .extend({ photoId: z.uuid("Foto inválida.") })
      .safeParse(input);
    if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Foto inválida.");
    const admin = createAdminClient();
    const { data: photo, error } = await admin
      .from("shipment_box_photos")
      .select("id, storage_path")
      .eq("id", parsed.data.photoId)
      .eq("customer_id", parsed.data.customerId)
      .eq("shipping_date", parsed.data.shippingDate)
      .maybeSingle();
    if (error || !photo) return failure("Foto não encontrada. Atualize o relatório.");
    const { error: deleteError } = await admin
      .from("shipment_box_photos")
      .delete()
      .eq("id", photo.id);
    if (deleteError) return failure("Não foi possível remover a foto.");
    await admin.storage.from(BOX_PHOTO_BUCKET).remove([photo.storage_path]);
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
