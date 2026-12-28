import "server-only";

import {
  assignBoxPhotosToShipments,
  BOX_PHOTO_BUCKET,
  boxPhotoVisibleToCustomer,
  type BoxPhoto,
} from "@/lib/box-photo";
import { spToday } from "@/lib/dates";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Shipment } from "@/lib/shipments";

/** URL assinada curta: foto da caixa nunca é pública. */
const SIGNED_URL_SECONDS = 60 * 60;

type PhotoRow = {
  id: string;
  storage_path: string;
  created_at: string;
  created_by?: string | null;
  needs_retake?: boolean | null;
  retake_reason?: string | null;
};

const isMissingBoxPhotoTable = (error: { code?: string; message: string }) =>
  error.code === "42P01" || /shipment_box_photos/i.test(error.message);

async function signedPhotos(rows: PhotoRow[]): Promise<BoxPhoto[]> {
  if (!rows.length) return [];
  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(BOX_PHOTO_BUCKET)
    .createSignedUrls(rows.map((row) => row.storage_path), SIGNED_URL_SECONDS);
  if (error) throw new Error("Não foi possível carregar a foto da caixa.");
  const urlByPath = new Map<string, string>();
  for (const item of data ?? []) {
    if (item.signedUrl && item.path) urlByPath.set(item.path, item.signedUrl);
    else if (item.error) {
      // Registro sem arquivo: nunca some em silêncio — loga para reconciliar.
      console.error(
        `[box-photo] arquivo ausente no bucket: path=${item.path ?? "?"} erro=${item.error}`,
      );
    }
  }
  return rows.flatMap((row) => {
    const url = urlByPath.get(row.storage_path);
    if (!url) {
      console.error(
        `[box-photo] foto sem URL assinada (registro sem arquivo?): id=${row.id} path=${row.storage_path}`,
      );
      return [];
    }
    return [{
      id: row.id,
      url,
      createdAt: row.created_at,
      needsRetake: Boolean(row.needs_retake),
      retakeReason: row.retake_reason ?? null,
    }];
  });
}

/** Fotos da caixa de um cliente numa data — visão da equipe (separação). */
export async function listBoxPhotosForAdmin(
  customerId: string,
  shippingDate: string,
): Promise<BoxPhoto[]> {
  const admin = createAdminClient();
  const withAuditColumns = await admin
    .from("shipment_box_photos")
    .select("id, storage_path, created_at, created_by, needs_retake, retake_reason")
    .eq("customer_id", customerId)
    .eq("shipping_date", shippingDate)
    .order("created_at");
  let rows: PhotoRow[];
  if (withAuditColumns.error) {
    if (isMissingBoxPhotoTable(withAuditColumns.error)) return [];
    // Migration do estresse ainda não aplicada: segue sem as colunas novas.
    if (!["42703", "PGRST204"].includes(withAuditColumns.error.code ?? "")) {
      throw new Error("Não foi possível carregar as fotos da caixa.");
    }
    const fallback = await admin
      .from("shipment_box_photos")
      .select("id, storage_path, created_at, created_by")
      .eq("customer_id", customerId)
      .eq("shipping_date", shippingDate)
      .order("created_at");
    if (fallback.error) {
      if (isMissingBoxPhotoTable(fallback.error)) return [];
      throw new Error("Não foi possível carregar as fotos da caixa.");
    }
    rows = (fallback.data ?? []) as PhotoRow[];
  } else {
    rows = (withAuditColumns.data ?? []) as PhotoRow[];
  }
  const photos = await signedPhotos(rows);
  // Quem fotografou, na própria lista (auditoria sem abrir um por um).
  const creatorIds = [...new Set(rows.map((row) => row.created_by).filter(Boolean))] as string[];
  if (!creatorIds.length) return photos;
  const { data: creators, error: creatorsError } = await admin
    .from("admin_profiles")
    .select("id, name")
    .in("id", creatorIds);
  if (creatorsError) {
    console.error(`[box-photo] não foi possível ler quem fotografou: ${creatorsError.message}`);
    return photos;
  }
  const nameById = new Map((creators ?? []).map((creator) => [creator.id, creator.name]));
  const creatorByPhoto = new Map(rows.map((row) => [row.id, row.created_by ?? null]));
  return photos.map((photo) => ({
    ...photo,
    createdByName: nameById.get(creatorByPhoto.get(photo.id) ?? "") ?? null,
  }));
}

/**
 * Anexa a foto da caixa aos envios do cliente — só onde o frete já foi
 * emitido e o período da caixa encerrou. Histórico fica por envio.
 * Erro de storage/banco degrada para "sem foto": Meus Envios nunca cai
 * por causa da foto.
 */
export async function attachCustomerBoxPhotos(
  shipments: Shipment[],
  customerId: string,
): Promise<Shipment[]> {
  try {
    const today = spToday();
    const visible = shipments.filter((shipment) => boxPhotoVisibleToCustomer(shipment, today));
    if (!visible.length) return shipments;
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("shipment_box_photos")
      .select("id, storage_path, created_at, shipment_id, shipping_date")
      .eq("customer_id", customerId)
      .in("shipping_date", [...new Set(visible.map((shipment) => shipment.batch_date))])
      .order("created_at");
    if (error) {
      if (isMissingBoxPhotoTable(error)) return shipments;
      console.error(`[box-photo] Meus Envios sem foto (consulta): ${error.message}`);
      return shipments;
    }
    const rows = (data ?? []) as (PhotoRow & { shipment_id: string | null; shipping_date: string })[];
    const signed = await signedPhotos(rows);
    const signedById = new Map(signed.map((photo) => [photo.id, photo]));
    // Regra única: foto pertence à primeira etiqueta emitida da caixa;
    // sem vínculo, só ao primeiro envio visível da data. Sem duplicar.
    const assigned = assignBoxPhotosToShipments(visible, rows);
    return shipments.map((shipment) => {
      if (!boxPhotoVisibleToCustomer(shipment, today)) return shipment;
      const photos = (assigned.get(shipment.id) ?? [])
        .map((row) => signedById.get(row.id))
        .filter((photo): photo is BoxPhoto => Boolean(photo))
        // Cliente não vê nome de quem fotografou nem marca interna.
        .map(({ id, url, createdAt }) => ({ id, url, createdAt }));
      return photos.length ? { ...shipment, boxPhotos: photos } : shipment;
    });
  } catch (error) {
    console.error(
      `[box-photo] Meus Envios sem foto (storage): ${error instanceof Error ? error.message : String(error)}`,
    );
    return shipments;
  }
}
